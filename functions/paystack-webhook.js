// POST /api/paystack-webhook — Paystack → us. Server-to-server only (no CORS).
// Set this URL in Paystack Dashboard → Settings → API Keys & Webhooks.
import { getDb } from './lib/db.js';
import { json, waNumber } from './lib/http.js';
import { signatureValid } from './lib/paystack.js';
import { notifyDesk } from './lib/notify.js';
import { emailPaid } from './lib/email.js';
import { fulfilStay } from './lib/fulfil.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  if (!raw || raw.length > 100000) return json(400, { error: 'Invalid payload' });
  const sig = (event.headers || {})['x-paystack-signature'] || (event.headers || {})['X-Paystack-Signature'];
  if (!signatureValid(raw, sig)) { console.warn('paystack webhook: bad signature'); return json(401, { error: 'Invalid signature' }); }

  let p; try { p = JSON.parse(raw); } catch { return json(400, { error: 'Invalid JSON' }); }
  if (p.event !== 'charge.success') return json(200, { received: true });
  const d = p.data || {};
  if (d.status !== 'success' || !d.reference || String(d.reference).length > 100) return json(200, { received: true });

  const db = getDb();
  // The amount that Paystack says was paid goes INTO the database function, which compares it to the quote.
  const { data, error } = await db.rpc('mark_booking_paid', {
    p_pay_ref: d.reference, p_amount_kobo: Number.isFinite(Number(d.amount)) ? Number(d.amount) : null,
    p_currency: d.currency || '', p_txn_id: String(d.id ?? '')
  });
  // A database failure is the one case where we WANT Paystack to retry (it retries on non-2xx).
  if (error || !data) { console.error('mark_booking_paid failed', error); return json(500, { error: 'Try again' }); }

  if (data.success && !data.already_processed) {
    const { data: row } = await db.from('booking_requests')
      .select('ref,checkin,checkout,nights,amount_kobo,guest_name,guest_email,guest_phone,notes,adults,children,guests,quote_id,rate_plan_id,rate_adr,rooms(name)').eq('ref', data.ref).single();
    if (row) {
      if (row.quote_id) {   // website booking: create the confirmed booking in Veurion before telling anyone it is done
        const f = await fulfilStay(db, row);
        if (!f.ok) {
          console.error('veurion fulfil failed', row.ref, f.reason);
          await db.rpc('flag_stay_failure', { p_ref: row.ref, p_reason: f.reason });
          await notifyDesk({ event: 'needs_review', ref: row.ref, reason: f.reason, paid_kobo: row.amount_kobo, expected_kobo: row.amount_kobo });
          return json(200, { received: true });
        }
      }
      const info = { ref: row.ref, room: row.rooms?.name, checkin: row.checkin, checkout: row.checkout, nights: row.nights, amount_kobo: row.amount_kobo };
      await Promise.allSettled([
        emailPaid({ ...info, name: row.guest_name, email: row.guest_email }),
        notifyDesk({ event: 'paid', ...info, guest_name: row.guest_name, guest_phone: row.guest_phone, guest_wa: waNumber(row.guest_phone),
          guests: row.guests || ((row.adults || 0) + (row.children || 0)) || null, notes: row.notes || '', paystack_txn: String(d.id ?? '') })
      ]);
    }
  } else if (!data.success) {
    // Money arrived but we could not match or trust it. A human must look today.
    console.error('paystack webhook: needs review', JSON.stringify(data));
    await notifyDesk({ event: 'needs_review', ref: data.ref || d.reference, reason: data.reason, paid_kobo: data.paid_kobo ?? d.amount, expected_kobo: data.expected_kobo ?? null });
  }
  return json(200, { received: true });
};
