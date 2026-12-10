// Every automatic message goes through notifyDesk(event). It decides who gets what and sends it on every channel set up
// (Telegram, CallMeBot, WhatsApp Cloud API, SMS),
// writes each attempt to notification_log, and retryFailed() (run by the 15-minute job) re-sends the ones that failed.
// A failed message must never fail a booking, so nothing here throws.
import { getDb } from './db.js';
import { naira, esc } from './http.js';
import { sendOne, targets } from './channels.js';
import { TEMPLATES } from './templates.js';
import { emailOwner } from './email.js';

const MAX_ATTEMPTS = 4;
const N = k => naira(k || 0);
const first = s => String(s || 'Guest').trim().split(/\s+/)[0];
const stay = b => `${b.room || 'room'}, ${b.checkin || '?'} to ${b.checkout || '?'}` + (b.nights ? ` (${b.nights} night${b.nights > 1 ? 's' : ''})` : '');
const who = b => [b.guest_name || 'guest', b.guest_phone || ''].filter(Boolean).join(', ');

// Who gets which template, with its values. Pure function, so it can be tested without sending anything.
export function plan(b) {
  const to = (aud, template, params) => [{ aud, template, params }];
  const guest = (template, params) => (b.guest_wa ? [{ aud: 'guest', to: b.guest_wa, template, params }] : []);
  const owner = 'owner', desk = 'desk', both = 'both';
  const refundText = b.refund_kobo > 0 ? `${N(b.refund_kobo)} will go back to your payment method within 5 to 10 business days.` : 'No refund applies under our refund policy.';
  switch (b.event) {
    case 'request':
      return to(desk, 'ulo_request_alert', [b.ref, stay(b), `${b.guests || '?'} guests, est. ${N(b.amount_kobo)}`, who(b) + (b.notes ? '. Note: ' + b.notes : '')]);
    case 'approved':
      return [...to(desk, 'ulo_approved_desk', [b.ref, stay(b), `${N(b.amount_kobo)} link sent, pay by ${b.expires_text || '?'}`, b.pay_url || '-']),
        ...guest('ulo_pay_link_guest', [first(b.guest_name), stay(b), N(b.amount_kobo), b.expires_text || 'soon', b.pay_url || '-'])];
    case 'reserved':
      return [...to(desk, 'ulo_reserve_desk', [b.ref, stay(b), `${N(b.amount_kobo)}, link ends ${b.expires_text}`]),
        ...guest('ulo_reserve_link_guest', [first(b.guest_name), stay(b), N(b.amount_kobo), b.expires_text, b.pay_url])];
    case 'paid':
      return [...to(both, 'ulo_paid_alert', [b.ref, stay(b), `${N(b.amount_kobo)} received by Paystack`, who(b) + (b.guests ? `, ${b.guests} guests` : '') + (b.notes ? '. Note: ' + b.notes : '')]),
        ...guest('ulo_confirmed_guest', [first(b.guest_name), b.ref, stay(b)])];
    case 'needs_review':
      return to(both, 'ulo_review_alert', [b.ref || 'unknown', b.reason || 'check payment',
        `paid ${b.paid_kobo != null ? N(b.paid_kobo) : '?'}${b.expected_kobo != null ? ', expected ' + N(b.expected_kobo) : ''}`, 'Open the staff page and check Paystack today.']);
    case 'release': case 'expired_release':
      return to(desk, 'ulo_release_alert', [b.ref, stay(b), b.event === 'release' ? 'Request cancelled' : 'Payment window ended', 'Remove the block in Veurion now.']);
    case 'cancelled':
      return [...to(both, 'ulo_cancelled_alert', [b.ref, stay(b), `Cancelled by ${b.staff || 'staff'}. ${b.reason || ''}`,
          (b.refund_kobo > 0 ? `Refund ${N(b.refund_kobo)} due.` : 'No refund due.') + (b.veurion_booking_id ? ` Cancel Veurion booking ${b.veurion_booking_id}.` : ' Cancel it in Veurion.')]),
        ...guest('ulo_cancelled_guest', [first(b.guest_name), b.ref, `${b.room || 'room'}, ${b.checkin} to ${b.checkout}`, refundText])];
    case 'refund_due':
      return to(owner, 'ulo_refund_due_alert', [b.ref, who(b), N(b.refund_kobo), 'Refund it from the Refunds due tab on the staff page.']);
    case 'refunded':
      return guest('ulo_refunded_guest', [first(b.guest_name), N(b.refund_kobo), b.ref]);
    case 'arrival_reminder':
      return guest('ulo_arrival_reminder_guest', [first(b.guest_name), stay(b), `from ${b.checkin_time || '14:00'}`, b.contact || '-']);
    case 'digest':
      return to(both, 'ulo_daily_digest', [b.date, b.arrivals || 'None', b.departures || 'None', b.attention || 'Nothing needs attention.']);
    default: return [];
  }
}

async function logRow(db, row) { try { await db.from('notification_log').insert(row); } catch (e) { console.error('notification_log insert failed', e.message); } }

// One audience message becomes one send (and one log row) per channel and recipient.
async function deliver(db, m, b) {
  return Promise.allSettled(targets(m.aud, m.to).map(async t => {
    const r = await sendOne(t.channel, { to: t.to, template: m.template, params: m.params });
    if (!r.ok && !r.skipped) console.error(t.channel, 'send failed', m.template, String(t.to).slice(-4), r.error);
    if (r.skipped) console.warn(t.channel, 'not configured; skipped', m.template);
    await logRow(db, { event: b.event, ref: b.ref || null, channel: t.channel, to_number: t.to, template: m.template, params: m.params,
      status: r.ok ? 'sent' : r.skipped ? 'skipped' : r.retry ? 'failed' : 'dead', attempts: 1, error: r.error || null, wa_id: r.id || null });
    return r;
  }));
}

// Money events also go to the owner by email, in case WhatsApp is down.
const MAIL = {
  paid: b => [`Payment received ${b.ref}`, `<p>${esc(b.guest_name)} paid <b>${N(b.amount_kobo)}</b>.</p><p>${esc(stay(b))}</p>`],
  needs_review: b => [`Payment needs a decision ${b.ref || ''}`, `<p>Reason: <b>${esc(b.reason)}</b>. Paid ${b.paid_kobo != null ? N(b.paid_kobo) : '?'}.</p><p>Open the staff page and check Paystack today.</p>`],
  cancelled: b => [`Booking cancelled ${b.ref}`, `<p>${esc(stay(b))} was cancelled by ${esc(b.staff)}. ${esc(b.reason)}</p><p>${b.refund_kobo > 0 ? 'Refund due: <b>' + N(b.refund_kobo) + '</b>.' : 'No refund due.'}</p>`],
  refund_due: b => [`Refund due ${b.ref}`, `<p>${esc(who(b))}: <b>${N(b.refund_kobo)}</b>. Use the Refunds due tab on the staff page.</p>`]
};

export async function notifyDesk(b) {
  try {
    const db = getDb();
    await Promise.allSettled([...plan(b).map(m => deliver(db, m, b)), MAIL[b.event] ? emailOwner(...MAIL[b.event](b)) : null].filter(Boolean));
  } catch (e) { console.error('notifyDesk failed', b?.event, e.message); }
  return true;
}

// Called every 15 minutes: re-send failed messages (up to 4 tries, only within 24 hours).
export async function retryFailed(db) {
  let n = 0;
  try {
    const since = new Date(Date.now() - 864e5).toISOString();
    const { data } = await db.from('notification_log').select('id,channel,to_number,template,params,attempts,created_at').eq('status', 'failed').gte('created_at', since).limit(40);
    for (const row of data || []) {
      if (row.attempts >= MAX_ATTEMPTS) continue;
      const r = await sendOne(row.channel || 'whatsapp', { to: row.to_number, template: row.template, params: row.params });
      const attempts = row.attempts + 1;
      await db.from('notification_log').update({ status: r.ok ? 'sent' : (r.retry && attempts < MAX_ATTEMPTS) ? 'failed' : 'dead', attempts, error: r.error || null, wa_id: r.id || null, updated_at: new Date().toISOString() }).eq('id', row.id);
      if (r.ok) n++;
    }
  } catch (e) { console.error('retryFailed', e.message); }
  return n;
}
