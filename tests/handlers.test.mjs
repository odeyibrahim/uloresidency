import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SITE_URL = 'https://uloresidency.com';
process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_secret'; process.env.STAFF_PASSWORD = 'a-long-staff-password'; process.env.STAFF_SESSION_SECRET = 's'.repeat(40);
process.env.RESEND_API_KEY = 'r'; process.env.RESEND_FROM = 'Ulo <stay@uloresidency.com>'; process.env.WA_TOKEN = 'wat'; process.env.WA_PHONE_ID = '555'; process.env.WA_OWNER = '2348000000001'; process.env.WA_DESK = '2348000000002';

const { state, reset } = await import('./stub-supabase.mjs');
const { handler: request } = await import('../functions/booking-request.js');
const { handler: login } = await import('../functions/staff-login.js');
const { handler: staff } = await import('../functions/staff-bookings.js');
const { handler: hook } = await import('../functions/paystack-webhook.js');
const { handler: status } = await import('../functions/booking-status.js');
const { handler: track } = await import('../functions/track.js');

let calls;
beforeEach(() => {
  reset(); calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null; calls.push({ url: String(url), body });
    if (String(url).includes('paystack.co')) return new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc' } }), { status: 200 });
    if (String(url).includes('graph.facebook.com')) return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 });
    if (String(url).includes('api.paystack.co/refund')) return new Response(JSON.stringify({ status: true }), { status: 200 });
    return new Response('{}', { status: 200 });
  };
});
const ORIGIN = { origin: 'https://uloresidency.com' };
const fut = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const guest = (o = {}) => ({ roomId: 'comfort', checkin: fut(20), checkout: fut(23), guests: 2, name: 'Ada Obi', email: 'ada@example.com', phone: '+234 801 234 5678', ...o });
const post = (h, body, headers = ORIGIN) => h({ httpMethod: 'POST', headers, body: JSON.stringify(body) });
const sent = k => calls.filter(c => c.url.includes(k));
const wa = () => sent('graph.facebook.com').map(c => ({ to: c.body.to, t: c.body.template.name, p: c.body.template.components[0].parameters.map(x => x.text) }));
const tpl = n => wa().filter(m => m.t === n);
const cookieOf = r => r.headers['Set-Cookie'].split(';')[0];
async function staffCookie() { return { ...ORIGIN, cookie: cookieOf(await post(login, { password: process.env.STAFF_PASSWORD })) }; }
const sign = b => crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(b).digest('hex');
const charge = (reference, amount, extra = {}) => { const raw = JSON.stringify({ event: 'charge.success', data: { id: 99, status: 'success', reference, amount, currency: 'NGN', ...extra } }); return { httpMethod: 'POST', headers: { 'x-paystack-signature': sign(raw) }, body: raw }; };

test('request: server sets the price and ignores the browser total', async () => {
  const r = await post(request, guest({ estimatedTotal: 1, amount: 1 }));
  assert.equal(r.statusCode, 200);
  const j = JSON.parse(r.body);
  assert.equal(state.rows[0].amount_kobo, 3 * 9500000);
  assert.match(j.amountText, /₦285,000/);
  assert.equal(sent('resend').length, 1); assert.equal(wa().length, 1);
  assert.equal(wa()[0].t, 'ulo_request_alert'); assert.equal(wa()[0].to, '2348000000002');   // front desk only
  assert.equal(state.nlog.length, 1); assert.equal(state.nlog[0].status, 'sent');
});
test('request: rejects foreign origin, bad email, short phone, too many guests; honeypot is silent', async () => {
  assert.equal((await post(request, guest(), { origin: 'https://evil.com' })).statusCode, 403);
  assert.equal((await post(request, guest({ email: 'nope' }))).statusCode, 400);
  assert.equal((await post(request, guest({ phone: '123' }))).statusCode, 400);
  assert.equal((await post(request, guest({ guests: 9 }))).statusCode, 400);
  const bot = await post(request, guest({ website: 'http://spam' })); assert.equal(bot.statusCode, 200);
  assert.equal(state.rows.length, 0); assert.equal(calls.length, 0);
});
test('request: a repeat submit returns the same request and sends no second alert', async () => {
  await post(request, guest()); calls.length = 0;
  const r = JSON.parse((await post(request, guest())).body);
  assert.equal(r.duplicate, true); assert.equal(state.rows.length, 1); assert.equal(calls.length, 0);
});
test('request: rate limit stops a flood', async () => {
  const codes = []; for (let i = 0; i < 7; i++) codes.push((await post(request, guest({ email: `u${i}@x.com` }), { ...ORIGIN, 'x-nf-client-connection-ip': '1.2.3.4' })).statusCode);
  assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]); assert.equal(codes[5], 429);
});
test('staff: needs a login; wrong password refused; tampered cookie refused', async () => {
  assert.equal((await staff({ httpMethod: 'GET', headers: {} })).statusCode, 401);
  assert.equal((await post(login, { password: 'wrong-wrong-wrong' })).statusCode, 401);
  const c = await staffCookie();
  assert.equal((await staff({ httpMethod: 'GET', headers: c })).statusCode, 200);
  assert.equal((await staff({ httpMethod: 'GET', headers: { cookie: c.cookie.slice(0, -2) + 'zz' } })).statusCode, 401);
});
test('approve: refuses without the Veurion confirmation, then issues an exact-amount link', async () => {
  await post(request, guest()); const ref = state.rows[0].ref; const c = await staffCookie(); calls.length = 0;
  assert.equal((await post(staff, { action: 'approve', ref }, c)).statusCode, 400);
  assert.equal(sent('paystack').length, 0);
  const r = await post(staff, { action: 'approve', ref, veurionBlocked: true }, c);
  assert.equal(r.statusCode, 200);
  const ps = sent('paystack')[0].body;
  assert.equal(ps.amount, 28500000); assert.equal(ps.currency, 'NGN'); assert.equal(ps.reference, ref + '-1');
  assert.equal(state.rows[0].pay_url, 'https://checkout.paystack.com/abc');
  assert.ok(sent('resend')[0].body.html.includes('https://checkout.paystack.com/abc'));
  assert.deepEqual(wa().map(m => m.t).sort(), ['ulo_approved_desk', 'ulo_pay_link_guest']);
  assert.equal(tpl('ulo_pay_link_guest')[0].to, '2348012345678'); assert.equal(tpl('ulo_pay_link_guest')[0].p[4], 'https://checkout.paystack.com/abc');
});
test('webhook: bad signature refused', async () => {
  const e = charge('x', 1); e.headers['x-paystack-signature'] = 'bad'; assert.equal((await hook(e)).statusCode, 401);
});
test('webhook: wrong amount is flagged for staff and never marks the booking paid', async () => {
  await post(request, guest()); const ref = state.rows[0].ref; const c = await staffCookie(); await post(staff, { action: 'approve', ref, veurionBlocked: true }, c); calls.length = 0;
  assert.equal((await hook(charge(ref + '-1', 9500000))).statusCode, 200);
  assert.equal(state.rows[0].status, 'needs_review');
  assert.equal(sent('resend').length, 0);
  assert.deepEqual(tpl('ulo_review_alert').map(m => m.to).sort(), ['2348000000001', '2348000000002']); assert.equal(tpl('ulo_review_alert')[0].p[1], 'amount_mismatch');
});
test('webhook: exact amount pays once; a repeat webhook sends nothing more', async () => {
  await post(request, guest()); const ref = state.rows[0].ref; const c = await staffCookie(); await post(staff, { action: 'approve', ref, veurionBlocked: true }, c); calls.length = 0;
  await hook(charge(ref + '-1', 28500000)); assert.equal(state.rows[0].status, 'paid');
  assert.equal(sent('resend').length, 1);
  assert.deepEqual(wa().map(m => m.t).sort(), ['ulo_confirmed_guest', 'ulo_paid_alert', 'ulo_paid_alert']);   // owner + desk + guest
  assert.equal(tpl('ulo_confirmed_guest')[0].to, '2348012345678');
  calls.length = 0; assert.equal((await hook(charge(ref + '-1', 28500000))).statusCode, 200); assert.equal(calls.length, 0);
});
test('webhook: unknown reference alerts staff; database failure returns 500 so Paystack retries', async () => {
  await hook(charge('SOMEONE-ELSE-1', 100)); assert.equal(tpl('ulo_review_alert')[0].p[1], 'unknown_reference');
  state.failRpc = 'mark_booking_paid'; assert.equal((await hook(charge('x', 1))).statusCode, 500);
});
test('decline: an approved request tells staff to release the Veurion block', async () => {
  await post(request, guest()); const ref = state.rows[0].ref; const c = await staffCookie(); await post(staff, { action: 'approve', ref, veurionBlocked: true }, c); calls.length = 0;
  const r = JSON.parse((await post(staff, { action: 'decline', ref, reason: 'room maintenance' }, c)).body);
  assert.equal(r.releaseVeurion, true); assert.equal(tpl('ulo_release_alert').length, 1); assert.equal(tpl('ulo_release_alert')[0].to, '2348000000002');
});
test('status page: needs the private token', async () => {
  await post(request, guest()); const { ref, status_token } = state.rows[0];
  assert.equal((await status({ httpMethod: 'GET', headers: {}, queryStringParameters: { ref, t: status_token } })).statusCode, 200);
  assert.equal((await status({ httpMethod: 'GET', headers: {}, queryStringParameters: { ref, t: 'b'.repeat(64) } })).statusCode, 404);
});

// ---------- cancel, refund, reminders, digest ----------
async function paidBooking() {
  await post(request, guest()); const ref = state.rows[0].ref; const c = await staffCookie();
  await post(staff, { action: 'approve', ref, veurionBlocked: true }, c);
  await hook(charge(ref + '-1', 28500000)); state.rows[0].paid_amount_kobo = 28500000; state.rows[0].paystack_txn_id = '99'; calls.length = 0;
  return { ref, c };
}
test('cancel: preview follows the refund policy; cancel uses it, tells everyone, and sets refund_due', async () => {
  const { ref, c } = await paidBooking();       // check-in is 20 days away: 100% tier
  const pv = JSON.parse((await post(staff, { action: 'cancel_preview', ref }, c)).body);
  assert.equal(pv.percent, 100); assert.equal(pv.refund_kobo, 28500000);
  assert.equal((await post(staff, { action: 'cancel', ref, reason: 'x' }, c)).statusCode, 400);
  const r = JSON.parse((await post(staff, { action: 'cancel', ref, reason: 'Guest changed plans' }, c)).body);
  assert.equal(r.status, 'refund_due'); assert.equal(state.rows[0].status, 'refund_due'); assert.equal(state.rows[0].refund_kobo, 28500000);
  assert.equal(tpl('ulo_cancelled_alert').length, 2); assert.equal(tpl('ulo_cancelled_guest').length, 1); assert.equal(tpl('ulo_refund_due_alert').length, 1);
  assert.equal(tpl('ulo_refund_due_alert')[0].to, '2348000000001');      // owner only
  assert.equal((await post(staff, { action: 'cancel', ref, reason: 'again' }, c)).statusCode, 409);   // cannot cancel twice
});
test('cancel: late cancellation with 0% refund goes straight to cancelled; override and bad amounts handled', async () => {
  const { ref, c } = await paidBooking(); state.rows[0].checkin = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const pv = JSON.parse((await post(staff, { action: 'cancel_preview', ref }, c)).body); assert.equal(pv.percent, 0);
  assert.equal((await post(staff, { action: 'cancel', ref, reason: 'late', refundNaira: 999999999 }, c)).statusCode, 400);
  const r = JSON.parse((await post(staff, { action: 'cancel', ref, reason: 'late' }, c)).body);
  assert.equal(r.status, 'cancelled'); assert.equal(tpl('ulo_refund_due_alert').length, 0);
  assert.match(tpl('ulo_cancelled_guest')[0].p[3], /No refund/);
});
test('cancel: staff can override the policy amount', async () => {
  const { ref, c } = await paidBooking();
  await post(staff, { action: 'cancel', ref, reason: 'goodwill', refundNaira: 100000 }, c);
  assert.equal(state.rows[0].refund_kobo, 10000000);
});
test('refund: calls Paystack with the stored transaction, marks refunded, tells the guest once', async () => {
  const { ref, c } = await paidBooking(); await post(staff, { action: 'cancel', ref, reason: 'Guest changed plans' }, c); calls.length = 0;
  const r = await post(staff, { action: 'refund', ref }, c); assert.equal(r.statusCode, 200);
  const ps = sent('api.paystack.co/refund')[0].body; assert.equal(ps.transaction, '99'); assert.equal(ps.amount, 28500000);
  assert.equal(state.rows[0].status, 'refunded');
  assert.equal(tpl('ulo_refunded_guest').length, 1); assert.equal(tpl('ulo_refunded_guest')[0].p[1], '₦285,000'); assert.equal(sent('resend').length, 1);
  assert.equal((await post(staff, { action: 'refund', ref }, c)).statusCode, 409);   // never refunds twice
  assert.equal(sent('api.paystack.co/refund').length, 1);
});
test('refund: a Paystack refusal releases the claim; an unknown outcome blocks a blind retry', async () => {
  const { ref, c } = await paidBooking(); await post(staff, { action: 'cancel', ref, reason: 'Guest changed plans' }, c);
  const base = globalThis.fetch;
  globalThis.fetch = async (u, o) => String(u).includes('/refund') ? new Response(JSON.stringify({ status: false, message: 'Transaction not found' }), { status: 404 }) : base(u, o);
  assert.equal((await post(staff, { action: 'refund', ref }, c)).statusCode, 502);
  assert.equal(state.rows[0].status, 'refund_due'); assert.equal(state.rows[0].refund_started_at, null);
  globalThis.fetch = async (u, o) => { if (String(u).includes('/refund')) throw new Error('timeout'); return base(u, o); };
  assert.equal((await post(staff, { action: 'refund', ref }, c)).statusCode, 502);
  assert.equal((await post(staff, { action: 'refund', ref }, c)).statusCode, 409);          // in progress: check Paystack first
  globalThis.fetch = base;
  assert.equal((await post(staff, { action: 'mark_refunded', ref }, c)).statusCode, 200);    // staff confirmed it in Paystack
  assert.equal(state.rows[0].status, 'refunded');
});
test('jobs: reminders go out once, only after 10:00 Lagos; digest once per day after 07:00', async () => {
  const { runReminders, runDigest } = await import('../functions/lib/jobs.js');
  const { createClient } = await import('@supabase/supabase-js'); const db = createClient();
  const { ref } = await paidBooking(); state.rows[0].checkin = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const at = h => Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') + (h - 1) * 36e5;     // h o'clock in Lagos today
  state.rows[0].checkin = new Date(at(12) + 864e5).toISOString().slice(0, 10);
  assert.equal(await runReminders(db, at(9)), 0);
  assert.equal(await runReminders(db, at(10)), 1); assert.equal(tpl('ulo_arrival_reminder_guest').length, 1);
  assert.equal(tpl('ulo_arrival_reminder_guest')[0].to, '2348012345678'); assert.match(tpl('ulo_arrival_reminder_guest')[0].p[3], /Lekki/);
  assert.equal(await runReminders(db, at(11)), 0);
  calls.length = 0; assert.equal(await runDigest(db, at(6)), false);
  assert.equal(await runDigest(db, at(8)), true); assert.equal(tpl('ulo_daily_digest').length, 2); assert.equal(await runDigest(db, at(9)), false);
});

test('track: accepts only known anonymous steps from our own site', async () => {
  assert.equal((await post(track, { sid: 'abc123def456', event: 'search' })).statusCode, 200);
  assert.equal((await post(track, { sid: 'abc123def456', event: 'pick_room', room: 'comfort' })).statusCode, 200);
  assert.equal((await post(track, { sid: 'abc123def456', event: 'steal_data' })).statusCode, 400);
  assert.equal((await post(track, { sid: 'x', event: 'search' })).statusCode, 400);
  assert.equal((await post(track, { sid: 'abc123def456', event: 'search' }, { origin: 'https://evil.com' })).statusCode, 403);
});
