// Runs every 15 minutes. 1) expires lapsed holds and tells staff which Veurion blocks to remove.
// 2) repairs web bookings that were paid but never reached Veurion (a crash or timeout after payment).
// 3) re-sends WhatsApp messages that failed, sends tomorrow's arrival reminders and the 7am summary.
import { getDb } from './lib/db.js';
import { notifyDesk, retryFailed } from './lib/notify.js';
import { runReminders, runDigest } from './lib/jobs.js';
import { fulfilStay } from './lib/fulfil.js';
import { emailPaid } from './lib/email.js';
import { waNumber } from './lib/http.js';

export default async () => {
  const db = getDb();
  const { data, error } = await db.rpc('expire_stale_bookings', { p_request_hours: 24 });
  if (error) { console.error('expire_stale_bookings failed', error); return new Response('error', { status: 500 }); }
  for (const r of data || []) {
    await notifyDesk({ event: r.was_approved ? 'expired_release' : 'expired', ref: r.ref, room: r.room_id, checkin: r.checkin, checkout: r.checkout, guest_name: r.guest_name });
  }
  const cut = m => new Date(Date.now() - m * 60000).toISOString();
  const { data: stuck } = await db.from('booking_requests')
    .select('ref,checkin,checkout,nights,amount_kobo,guest_name,guest_email,guest_phone,notes,quote_id,rate_plan_id,rate_adr,fulfil_started_at,rooms(name)')
    .eq('status', 'paid').not('quote_id', 'is', null).is('veurion_booking_id', null).lt('paid_at', cut(2));
  let repaired = 0;
  for (const row of stuck || []) {
    if (row.fulfil_started_at) {
      // an attempt began and we never heard back: Veurion may or may not hold it. Booking twice would be worse, so a person checks.
      if (row.fulfil_started_at < cut(10)) {
        await db.rpc('flag_stay_failure', { p_ref: row.ref, p_reason: 'veurion_unknown: search Veurion for this guest before doing anything' });
        await notifyDesk({ event: 'needs_review', ref: row.ref, reason: 'veurion_unknown', paid_kobo: row.amount_kobo, expected_kobo: row.amount_kobo });
      }
      continue;
    }
    const f = await fulfilStay(db, row);
    if (f.ok && !f.skipped) {
      repaired++;
      const info = { ref: row.ref, room: row.rooms?.name, checkin: row.checkin, checkout: row.checkout, nights: row.nights, amount_kobo: row.amount_kobo };
      await Promise.allSettled([emailPaid({ ...info, name: row.guest_name, email: row.guest_email }), notifyDesk({ event: 'paid', ...info, guest_name: row.guest_name, guest_wa: waNumber(row.guest_phone) })]);
    } else if (!f.ok) {
      await db.rpc('flag_stay_failure', { p_ref: row.ref, p_reason: f.reason });
      await notifyDesk({ event: 'needs_review', ref: row.ref, reason: f.reason, paid_kobo: row.amount_kobo, expected_kobo: row.amount_kobo });
    }
  }
  try { const n = new Date(); if (n.getUTCHours() === 2 && n.getUTCMinutes() < 15) await db.from('funnel_events').delete().lt('created_at', cut(90 * 1440)); } catch (e) { console.error('funnel cleanup failed', e.message); }
  const retried = await retryFailed(db);
  let reminded = 0, digest = false;
  try { reminded = await runReminders(db); digest = await runDigest(db); } catch (e) { console.error('reminders/digest failed', e.message); }
  return new Response(JSON.stringify({ expired: (data || []).length, repaired, retried, reminded, digest }), { status: 200 });
};
export const config = { schedule: '*/15 * * * *' };
