// POST /api/checkout {quote, ratePlanId, name, email, phone, notes} -> {payUrl}
// The price is Veurion's own charge calculation. Nothing is booked in Veurion until the payment is verified.
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed, siteUrl, waNumber } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';
import { vCall, ROOM_MAP } from './lib/veurion.js';
import { initialize } from './lib/paystack.js';
import { emailPayLink } from './lib/email.js';
import { notifyDesk } from './lib/notify.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  const b = readJson(event); if (!b) return json(400, { error: 'Invalid request' });
  if (b.website) return json(200, { ok: true, payUrl: '' });
  const name = String(b.name || '').trim(), email = String(b.email || '').trim().toLowerCase(), phone = String(b.phone || '').trim();
  if (name.length < 2 || name.length > 120) return json(400, { error: 'Please enter your full name.', field: 'name' });
  if (!/^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/.test(email)) return json(400, { error: 'Please enter a valid email address.', field: 'email' });
  if (phone.replace(/\D/g, '').length < 10 || phone.length > 40) return json(400, { error: 'Please enter a phone number with at least 10 digits.', field: 'phone' });
  if (!/^[0-9a-f-]{36}$/.test(String(b.quote || '')) || !/^\d{1,9}$/.test(String(b.ratePlanId || ''))) return json(400, { error: 'Please search again.' });

  const reserve = b.mode === 'reserve';
  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'checkout', 8, 10))) return json(429, { error: 'Too many attempts. Please wait a few minutes.' });
  if (reserve && !(await rateLimit(db, getClientIp(event), 'reserve', 4, 60))) return json(429, { error: 'Too many reservations. Please pay now, or message us on WhatsApp.' });
  const { data: q } = await db.from('stay_quotes').select('*').eq('id', b.quote).single();
  if (!q || Date.parse(q.expires_at) < Date.now()) return json(410, { error: 'These prices have expired. Please search again.' });
  const view = q.view_data, gone = new Set((view.unavailable_room_types || []).map(x => String(x.id)));
  const plan = (view.available_rate_plans || []).find(p => String(p.rate_plan_id) === String(b.ratePlanId));
  const roomId = plan && ROOM_MAP[plan.room_type_id];
  if (!plan || !roomId || gone.has(String(plan.room_type_id))) return json(409, { error: 'That room is no longer available. Please search again.' });
  if (q.adults > Number(plan.max_adults) || q.adults + q.children > 8) return json(400, { error: 'That is more guests than this room sleeps.' });

  if (reserve && q.checkin <= new Date(Date.now() + 36e5).toISOString().slice(0, 10)) return json(400, { error: 'For arrival today, please pay now.' });

  let total;
  try { const c = await vCall('booking/booking_engine_charge_calculation', { rate_plan_id: plan.rate_plan_id, data: view }); total = c?.status ? Number(c.data?.view_data?.total) : NaN; }
  catch (e) { console.error('checkout: charge calc failed', e.message); }
  if (!(total > 0)) return json(502, { error: 'We could not confirm the price. Please message us on WhatsApp.' });

  const { data: a, error } = await db.rpc('create_stay_booking', {
    p_room_id: roomId, p_checkin: q.checkin, p_checkout: q.checkout, p_adults: q.adults, p_children: q.children,
    p_amount_kobo: Math.round(total * 100), p_quote: q.id, p_rate_plan: String(plan.rate_plan_id), p_adr: Math.round(Number(plan.average_daily_rate)),
    p_name: name, p_email: email, p_phone: phone, p_notes: b.notes ? String(b.notes) : null, p_utm: {}, p_hold_minutes: reserve ? 1440 : 30
  });
  if (error || !a?.success) { console.error('checkout: create_stay_booking', error, a); return json(500, { error: 'We could not start your booking. Please message us on WhatsApp.' }); }
  const expiresAt = a.expires_at || new Date(Date.now() + (reserve ? 1440 : 30) * 60000).toISOString();
  const done = url => ({ ok: true, payUrl: url, ref: a.ref, token: a.token, ...(reserve ? { reserved: true, expiresAt } : {}) });
  const send = async url => {
    if (!reserve) return;
    const expires_text = new Date(expiresAt).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const info = { ref: a.ref, room: plan.room_type_name, checkin: q.checkin, checkout: q.checkout, nights: Math.round((Date.parse(q.checkout) - Date.parse(q.checkin)) / 864e5), amount_kobo: Math.round(total * 100), pay_url: url, expires_text };
    await Promise.allSettled([emailPayLink({ ...info, unheld: true, name, email }), notifyDesk({ event: 'reserved', ...info, guest_name: name, guest_wa: waNumber(phone) })]);
  };
  if (a.reused && a.pay_url) { await send(a.pay_url); return json(200, done(a.pay_url)); }
  try {
    const url = await initialize({ email, amountKobo: Math.round(total * 100), reference: a.pay_ref || a.ref + '-1',
      callbackUrl: `${siteUrl()}/status.html?ref=${encodeURIComponent(a.ref)}&t=${a.token}`, metadata: { booking_ref: a.ref } });
    await db.rpc('set_booking_pay_url', { p_pay_ref: a.pay_ref || a.ref + '-1', p_url: url });
    await send(url);
    return json(200, done(url));
  } catch (e) { console.error('checkout: paystack init failed', a.ref, e.message); return json(502, { error: 'Payment could not start. Please try again.' }); }
};
