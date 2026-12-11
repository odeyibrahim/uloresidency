// The money path: search -> checkout -> pay -> book in Veurion, plus every way it can go wrong after the guest has paid.
// A fake Veurion, Paystack, Resend and WhatsApp stand in for the real services (these tests do not prove the real ones).
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SITE_URL = 'https://uloresidency.com';
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_secret'; process.env.STAFF_PASSWORD = 'a-long-staff-password'; process.env.STAFF_SESSION_SECRET = 's'.repeat(40);
process.env.RESEND_API_KEY = 'r'; process.env.RESEND_FROM = 'Ulo <stay@uloresidency.com>'; process.env.WA_TOKEN = 'wat'; process.env.WA_PHONE_ID = '555';
process.env.WA_OWNER = '2348000000001'; process.env.WA_DESK = '2348000000002'; process.env.VEURION_API_KEY = 'vk'; delete process.env.OWNER_EMAIL;

const { state, reset, createClient } = await import('./stub-supabase.mjs');
const { handler: availability } = await import('../functions/availability.js');
const { handler: checkout } = await import('../functions/checkout.js');
const { handler: hook } = await import('../functions/paystack-webhook.js');
const { handler: staff } = await import('../functions/staff-bookings.js');
const { handler: login } = await import('../functions/staff-login.js');
const { default: expireJob } = await import('../functions/booking-expire.js');
const { runDigest } = await import('../functions/lib/jobs.js');

let calls, V;
const ok = x => new Response(JSON.stringify(x), { status: 200 });
beforeEach(() => {
  reset(); calls = []; V = { searchFails: false, gone: false, adr: '95000', createFails: false, createRefuses: false };
  globalThis.fetch = async (url, o = {}) => {
    const u = String(url);
    if (u.includes('travelhub247.com')) {
      const op = u.split('/v2/')[1], f = Object.fromEntries(new URLSearchParams(o.body)); calls.push({ url: u, op, f });
      if (op === 'booking/check_room_type_availability') {
        if (V.searchFails) throw new Error('timeout');
        return ok({ status: true, data: { company_data: { id: 11 }, view_data: { unavailable_room_types: V.gone ? [{ id: 16 }] : [],
          available_rate_plans: [{ rate_plan_id: '7', room_type_id: '16', room_type_name: 'Comfort Zone', rate_plan_name: 'Standard', max_adults: '2', average_daily_rate: V.adr, is_shown_in_online_booking_engine: '1', description: '', images: null }] } } });
      }
      if (op === 'booking/booking_engine_charge_calculation') return ok({ status: true, data: { view_data: { total: 285000 } } });
      if (op === 'booking/create_booking') { if (V.createFails) throw new Error('timeout'); return V.createRefuses ? ok({ status: false, msg: 'Room not available' }) : ok({ status: true, booking_id: 480 }); }
    }
    const body = o.body ? JSON.parse(o.body) : null; calls.push({ url: u, body });
    if (u.includes('paystack.co')) return ok({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc' } });
    if (u.includes('graph.facebook.com')) return ok({ messages: [{ id: 'w1' }] });
    return ok({});
  };
});
const ORIGIN = { origin: 'https://uloresidency.com' };
const fut = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const post = (h, body, headers = ORIGIN) => h({ httpMethod: 'POST', headers, body: JSON.stringify(body) });
const op = k => calls.filter(c => c.op === k), sent = k => calls.filter(c => c.url.includes(k));
const create = () => op('booking/create_booking');
const wa = n => sent('graph.facebook.com').map(c => ({ to: c.body.to, t: c.body.template.name, p: c.body.template.components[0].parameters.map(x => x.text) })).filter(m => !n || m.t === n);
const sign = b => crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(b).digest('hex');
const charge = (reference, amount) => { const raw = JSON.stringify({ event: 'charge.success', data: { id: 99, status: 'success', reference, amount, currency: 'NGN' } }); return { httpMethod: 'POST', headers: { 'x-paystack-signature': sign(raw) }, body: raw }; };
const guest = { name: 'Ada Obi', email: 'ada@example.com', phone: '+234 801 234 5678' };
async function staffCookie() { return { ...ORIGIN, cookie: (await post(login, { password: process.env.STAFF_PASSWORD })).headers['Set-Cookie'].split(';')[0] }; }
async function startCheckout(extra = {}) {
  const a = JSON.parse((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2, children: 0 })).body);
  const r = await post(checkout, { quote: a.quote, ratePlanId: a.rooms[0].ratePlanId, ...guest, ...extra });
  return { a, r, j: JSON.parse(r.body), row: state.rows[0] };
}
async function paid() { const s = await startCheckout(); calls.length = 0; const w = await hook(charge(s.row.ref + '-1', 28500000)); return { ...s, w }; }

test('availability: live rooms and rates, quote saved, sold-out room types dropped', async () => {
  const a = JSON.parse((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2, children: 0 })).body);
  assert.equal(a.rooms.length, 1); assert.equal(a.rooms[0].siteRoomId, 'comfort'); assert.equal(a.rooms[0].estimate, 285000); assert.equal(state.quotes.length, 1);
  V.gone = true; assert.equal(JSON.parse((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2 })).body).rooms.length, 0);
  V.searchFails = true; assert.equal((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2 })).statusCode, 502);
  assert.equal((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2 }, { origin: 'https://evil.com' })).statusCode, 403);
});
test('checkout: price is Veurion\'s, the Paystack link is for that exact amount, and NOTHING is booked in Veurion yet', async () => {
  const { r, j, row } = await startCheckout({ estimatedTotal: 1 });
  assert.equal(r.statusCode, 200); assert.equal(j.payUrl, 'https://checkout.paystack.com/abc');
  const ps = sent('paystack')[0].body; assert.equal(ps.amount, 28500000); assert.equal(ps.reference, row.ref + '-1');
  assert.equal(row.status, 'approved'); assert.equal(op('booking/booking_engine_charge_calculation').length, 1); assert.equal(create().length, 0);
  const again = JSON.parse((await post(checkout, { quote: state.quotes[0].id, ratePlanId: '7', ...guest })).body); assert.equal(again.ref, row.ref); assert.equal(state.rows.length, 1);   // a double click reuses the same booking
});
test('checkout: refuses bad details, a foreign origin, an expired quote and a room that sold out since the search', async () => {
  const a = JSON.parse((await post(availability, { checkin: fut(20), checkout: fut(23), adults: 2 })).body);
  const go = (o, h) => post(checkout, { quote: a.quote, ratePlanId: '7', ...guest, ...o }, h);
  assert.equal((await go({ email: 'nope' })).statusCode, 400); assert.equal((await go({ phone: '12' })).statusCode, 400); assert.equal((await go({}, { origin: 'https://evil.com' })).statusCode, 403);
  assert.equal((await go({ ratePlanId: '99' })).statusCode, 409);
  state.quotes[0].view_data.unavailable_room_types = [{ id: 16 }]; assert.equal((await go({})).statusCode, 409);
  state.quotes[0].view_data.unavailable_room_types = []; state.quotes[0].expires_at = new Date(Date.now() - 1000).toISOString(); assert.equal((await go({})).statusCode, 410);
  assert.equal(state.rows.length, 0); assert.equal(sent('paystack').length, 0);
});
test('pay then book: a verified payment creates the Veurion booking once; confirmations go out; a repeat webhook does nothing', async () => {
  const { row, w } = await paid();
  assert.equal(w.statusCode, 200); assert.equal(row.status, 'paid'); assert.equal(row.veurion_booking_id, '480');
  assert.equal(create().length, 1); const f = create()[0].f; assert.equal(f.rate_plan_id, '7'); assert.equal(f['form_data[customer_name]'], 'Ada Obi'); assert.equal(f.booking_engine_booking_status, '1');
  assert.equal(sent('resend').length, 1); assert.deepEqual(wa().map(m => m.t).sort(), ['ulo_confirmed_guest', 'ulo_paid_alert', 'ulo_paid_alert']);
  calls.length = 0; assert.equal((await hook(charge(row.ref + '-1', 28500000))).statusCode, 200); assert.equal(create().length, 0); assert.equal(calls.length, 0);
});
test('wrong amount paid: flagged, never booked in Veurion', async () => {
  const s = await startCheckout(); calls.length = 0; await hook(charge(s.row.ref + '-1', 9500000));
  assert.equal(s.row.status, 'needs_review'); assert.equal(create().length, 0); assert.equal(sent('resend').length, 0);
});
for (const [name, set, reason, searches] of [
  ['room gone after payment', () => { V.gone = true; }, 'room_gone', 1],
  ['price changed after payment', () => { V.adr = '99000'; }, 'price_changed', 1],
  ['Veurion unreachable after payment', () => { V.searchFails = true; }, 'veurion_unreachable', 2],
  ['Veurion times out while booking', () => { V.createFails = true; }, 'veurion_error', 1],
  ['Veurion refuses the booking', () => { V.createRefuses = true; }, 'veurion_refused', 1]
]) test(`pay then book: ${name} -> the desk is told, the guest is not told "confirmed", and there is no second booking`, async () => {
  const s = await startCheckout(); set(); calls.length = 0;
  assert.equal((await hook(charge(s.row.ref + '-1', 28500000))).statusCode, 200);
  assert.equal(s.row.status, 'needs_review'); assert.ok(s.row.review_reason.startsWith(reason), s.row.review_reason);
  assert.equal(op('booking/check_room_type_availability').length, searches);
  assert.equal(sent('resend').length, 0); assert.equal(wa('ulo_confirmed_guest').length, 0); assert.equal(wa('ulo_review_alert').length, 2);
  if (reason === 'veurion_error' || reason === 'veurion_refused') assert.equal(create().length, 1); else assert.equal(create().length, 0);
  calls.length = 0; await hook(charge(s.row.ref + '-1', 28500000)); assert.equal(create().length, 0);      // Paystack retrying the webhook cannot book it
});
test('repair job: a paid booking that never reached Veurion is booked; an unclear attempt is left to a person', async () => {
  const { row } = await paid(); Object.assign(row, { status: 'paid', veurion_booking_id: null, fulfil_started_at: null, review_reason: null, paid_at: new Date(Date.now() - 10 * 60000).toISOString() }); calls.length = 0;
  const j = JSON.parse(await (await expireJob()).text()); assert.equal(j.repaired, 1); assert.equal(row.veurion_booking_id, '480'); assert.equal(create().length, 1);
  Object.assign(row, { veurion_booking_id: null, fulfil_started_at: new Date(Date.now() - 20 * 60000).toISOString() }); calls.length = 0;
  await expireJob(); assert.equal(create().length, 0); assert.equal(row.status, 'needs_review'); assert.match(row.review_reason, /veurion_unknown/);
});
test('booked by hand: staff record the Veurion number, the guest is confirmed, the reminder works, and nothing can be overwritten', async () => {
  const s = await startCheckout(); V.createFails = true; await hook(charge(s.row.ref + '-1', 28500000)); const row = s.row, c = await staffCookie(); calls.length = 0;
  assert.equal(row.status, 'needs_review');
  assert.equal((await post(staff, { action: 'resolve', ref: row.ref, outcome: 'honour' }, c)).statusCode, 400);                 // cannot "honour" what is not in Veurion
  assert.equal((await post(staff, { action: 'booked_by_hand', ref: row.ref, veurionBookingId: 'bad id!' }, c)).statusCode, 400);
  assert.equal((await post(staff, { action: 'booked_by_hand', ref: row.ref, veurionBookingId: '480' }, { cookie: c.cookie })).statusCode, 403);
  const r = await post(staff, { action: 'booked_by_hand', ref: row.ref, veurionBookingId: '480' }, c); assert.equal(r.statusCode, 200);
  assert.equal(row.status, 'paid'); assert.equal(row.veurion_booking_id, '480'); assert.equal(sent('resend').length, 1); assert.equal(wa('ulo_confirmed_guest').length, 1); assert.equal(wa('ulo_paid_alert').length, 2);
  assert.equal((await post(staff, { action: 'booked_by_hand', ref: row.ref, veurionBookingId: '481' }, c)).statusCode, 409); assert.equal(row.veurion_booking_id, '480');
  assert.equal((await createClient().rpc('claim_arrival_reminders', { p_date: row.checkin })).data.length, 1);
  calls.length = 0; await expireJob(); assert.equal(create().length, 0);                                                            // the repair job leaves it alone
});
test('booked by hand: a wrong-amount payment cannot be confirmed this way', async () => {
  const s = await startCheckout(); await hook(charge(s.row.ref + '-1', 9500000)); const c = await staffCookie();
  assert.equal((await post(staff, { action: 'booked_by_hand', ref: s.row.ref, veurionBookingId: '480' }, c)).statusCode, 409); assert.equal(s.row.status, 'needs_review');
});
test('staff page API: failed messages are listed (number masked) and a staff login is needed', async () => {
  const c = await staffCookie(), now = new Date().toISOString();
  state.nlog.push({ id: 1, event: 'paid', ref: 'ULO-A', channel: 'sms', to_number: '2348012345678', template: 'ulo_confirmed_guest', status: 'dead', attempts: 4, error: '400 bad', created_at: now },
    { id: 2, event: 'paid', channel: 'sms', to_number: '2348012345678', template: 'ulo_confirmed_guest', status: 'sent', attempts: 1, created_at: now });
  assert.equal((await staff({ httpMethod: 'GET', headers: {}, queryStringParameters: { view: 'messages' } })).statusCode, 401);
  const m = JSON.parse((await staff({ httpMethod: 'GET', headers: c, queryStringParameters: { view: 'messages' } })).body).messages;
  assert.equal(m.length, 1); assert.equal(m[0].to_number, '…5678');
});
test('morning summary mentions messages that gave up', async () => {
  state.nlog.push({ id: 1, event: 'paid', channel: 'sms', to_number: '234', template: 'ulo_paid_alert', status: 'dead', attempts: 4, created_at: new Date().toISOString() });
  const at8 = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') + 7 * 36e5; calls.length = 0;
  assert.equal(await runDigest(createClient(), at8), true); assert.match(wa('ulo_daily_digest')[0].p[3], /1 message failed to send/);
});
