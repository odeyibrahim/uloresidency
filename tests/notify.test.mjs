import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://x'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k'; process.env.SITE_URL = 'https://uloresidency.com';
process.env.WA_TOKEN = 't'; process.env.WA_PHONE_ID = '1'; process.env.WA_OWNER = '2348000000001'; process.env.WA_DESK = '2348000000002, 08000000003';
process.env.RESEND_API_KEY = 'r'; process.env.RESEND_FROM = 'Ulo <s@u.com>'; process.env.OWNER_EMAIL = 'owner@example.com';

const { state, reset } = await import('./stub-supabase.mjs');
const { TEMPLATES, varCount } = await import('../functions/lib/templates.js');
const { plan, notifyDesk, retryFailed } = await import('../functions/lib/notify.js');
const { refundFor, tierLines, lagosToday, daysUntil, DEFAULT_TIERS } = await import('../functions/lib/refund.js');
const { createClient } = await import('@supabase/supabase-js');

let calls, waStatus;
beforeEach(() => {
  reset(); calls = []; waStatus = 200;
  globalThis.fetch = async (url, o = {}) => {
    calls.push({ url: String(url), body: o.body ? JSON.parse(o.body) : null });
    if (String(url).includes('graph.facebook.com')) return waStatus === 200 ? new Response(JSON.stringify({ messages: [{ id: 'w1' }] }), { status: 200 }) : new Response(JSON.stringify({ error: { message: 'down' } }), { status: waStatus });
    return new Response('{}', { status: 200 });
  };
});

const B = { ref: 'ULO-K4M9TX', room: 'Sanctuary', checkin: '2026-12-20', checkout: '2026-12-22', nights: 2, amount_kobo: 34000000, refund_kobo: 34000000, guest_name: 'Ada Obi', guest_phone: '08012345678', guest_wa: '2348012345678', guests: 2, pay_url: 'https://p/x', expires_text: 'Sat 14:00', reason: 'room_gone', staff: 'Ngozi', veurion_booking_id: '480', date: 'Sat 20 Dec', paid_kobo: 1, expected_kobo: 1, contact: 'c' };
const EVENTS = ['request', 'approved', 'paid', 'needs_review', 'release', 'expired_release', 'cancelled', 'refund_due', 'refunded', 'arrival_reminder', 'digest'];

test('templates: no variable at the start or end, none side by side, numbered in order', () => {
  for (const [name, t] of Object.entries(TEMPLATES)) {
    assert.ok(!/^\{\{/.test(t.body), name + ' starts with a variable');
    assert.ok(!/\{\{\d+\}\}[.!?\s]*$/.test(t.body), name + ' ends with a variable');
    assert.ok(!/\}\}\s*\{\{/.test(t.body), name + ' has adjacent variables');
    const order = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map(m => +m[1]);
    assert.deepEqual(order, order.map((_, i) => i + 1), name + ' variables are not in order 1,2,3');
    assert.equal(t.example.length, varCount(t.body), name + ' sample count');
    assert.ok(/^[a-z0-9_]+$/.test(name));
  }
});
test('plan: every event fills exactly the number of variables its template has, and never an empty value', () => {
  for (const e of EVENTS) {
    const msgs = plan({ ...B, event: e });
    assert.ok(msgs.length > 0, e + ' sends nothing');
    for (const m of msgs) {
      assert.equal(m.params.length, varCount(TEMPLATES[m.template].body), e + ' -> ' + m.template);
      assert.ok(m.params.every(p => String(p).trim().length), e + ' has an empty value');
    }
  }
  assert.deepEqual(plan({ ...B, event: 'unknown' }), []);
});
test('plan: who is told what', () => {
  const to = e => plan({ ...B, event: e }).map(m => m.template + '>' + m.aud).sort();
  assert.deepEqual(to('paid'), ['ulo_confirmed_guest>guest', 'ulo_paid_alert>both']);
  assert.deepEqual(to('request'), ['ulo_request_alert>desk']);
  assert.deepEqual(to('refund_due'), ['ulo_refund_due_alert>owner']);
  assert.deepEqual(plan({ ...B, event: 'paid', guest_wa: '' }).filter(m => m.aud === 'guest'), []);   // no valid guest number: no guest message
});
test('plan: cancelled message tells staff to cancel in Veurion and the guest the refund amount', () => {
  const m = plan({ ...B, event: 'cancelled' });
  assert.match(m.find(x => x.template === 'ulo_cancelled_alert').params[3], /Veurion booking 480/);
  assert.match(m.find(x => x.template === 'ulo_cancelled_guest').params[3], /₦340,000/);
  assert.match(plan({ ...B, event: 'cancelled', refund_kobo: 0 }).find(x => x.template === 'ulo_cancelled_guest').params[3], /No refund/);
});
test('notifyDesk: sends to everyone, logs each message, emails the owner a backup for money events', async () => {
  await notifyDesk({ ...B, event: 'paid' });
  assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 4);
  assert.equal(state.nlog.length, 4); assert.ok(state.nlog.every(r => r.status === 'sent' && r.wa_id === 'w1'));
  assert.equal(calls.filter(c => c.url.includes('resend')).length, 1);
  assert.deepEqual(calls.find(c => c.url.includes('resend')).body.to, ['owner@example.com']);
  const p = calls.find(c => c.url.includes('graph.facebook.com')).body;
  assert.equal(p.type, 'template'); assert.equal(p.template.language.code, 'en');
});
test('notifyDesk: values are flattened for Meta (no line breaks) and a failure never throws', async () => {
  waStatus = 500;
  await notifyDesk({ ...B, event: 'request', notes: 'line one\nline two\n\n\nthree' });
  const v = calls.find(c => c.url.includes('graph.facebook.com')).body.template.components[0].parameters.map(x => x.text);
  assert.ok(v.every(x => !/[\n\r\t]/.test(x)));
  assert.equal(state.nlog[0].status, 'failed');
});
test('retryFailed: resends failures, gives up after 4 attempts, never resends sent ones', async () => {
  waStatus = 500; await notifyDesk({ ...B, event: 'refunded' }); assert.equal(state.nlog[0].status, 'failed');
  const db = createClient();
  assert.equal(await retryFailed(db), 0); assert.equal(state.nlog[0].attempts, 2);     // still down
  waStatus = 200; assert.equal(await retryFailed(db), 1);
  assert.equal(state.nlog[0].status, 'sent'); assert.equal(state.nlog[0].attempts, 3);
  const n = calls.length; assert.equal(await retryFailed(db), 0); assert.equal(calls.length, n);
  reset(); waStatus = 500; await notifyDesk({ ...B, event: 'refunded' });
  for (let i = 0; i < 6; i++) await retryFailed(db);
  assert.equal(state.nlog[0].status, 'dead'); assert.equal(state.nlog[0].attempts, 4);
});
test('notifyDesk: not configured means skipped, not an error', async () => {
  const t = process.env.WA_TOKEN; delete process.env.WA_TOKEN;
  try { await notifyDesk({ ...B, event: 'refunded' }); assert.equal(state.nlog[0].status, 'skipped'); assert.equal(calls.length, 0); } finally { process.env.WA_TOKEN = t; }
});
test('refund policy math: tiers, boundaries and Lagos time', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const r = d => refundFor({ checkin: new Date(Date.parse('2026-12-01') + d * 864e5).toISOString().slice(0, 10), amountKobo: 28500001, now });
  assert.equal(r(30).percent, 100); assert.equal(r(7).percent, 100); assert.equal(r(6).percent, 50); assert.equal(r(3).percent, 50);
  assert.equal(r(2).percent, 0); assert.equal(r(0).percent, 0); assert.equal(r(-1).percent, 0);
  assert.equal(r(5).refundKobo, 14250001);   // rounded, never above the amount
  assert.equal(refundFor({ checkin: '2026-12-10', amountKobo: 1000, now, tiers: [{ days: 0, percent: 80 }] }).refundKobo, 800);
  assert.equal(lagosToday(Date.parse('2026-12-01T23:30:00Z')), '2026-12-02');            // 00:30 in Lagos is already tomorrow
  assert.equal(daysUntil('2026-12-02', Date.parse('2026-12-01T23:30:00Z')), 0);
  assert.deepEqual(DEFAULT_TIERS.map(t => t.percent), [100, 50, 0]);
});
test('refund policy page text reads naturally', () => {
  assert.deepEqual(tierLines(DEFAULT_TIERS), ['7 or more days before check-in: Full refund (100%)', '3 to 6 days before check-in: 50% refund', 'Less than 3 days before check-in, or no-show: No refund']);
});
test('content validator: refund schedule rules', async () => {
  const { mergeContent } = await import('../functions/lib/content.js');
  const fs = await import('node:fs'); const base = JSON.parse(fs.readFileSync('content/site.json', 'utf8'));
  const tryTiers = t => mergeContent(base, { site: { refundTiers: t } });
  const ok = tryTiers([{ days: 3, percent: 50 }, { days: 14, percent: 100 }, { days: 0, percent: 0 }]);
  assert.ok(ok.ok); assert.deepEqual(ok.content.site.refundTiers.map(t => t.days), [14, 3, 0]);      // sorted
  assert.ok(!tryTiers([{ days: 7, percent: 100 }]).ok);                                              // needs a 0-day line
  assert.ok(!tryTiers([{ days: 7, percent: 50 }, { days: 3, percent: 100 }, { days: 0, percent: 0 }]).ok);   // refund cannot grow nearer to check-in
  assert.ok(!tryTiers([{ days: 7, percent: 100 }, { days: 7, percent: 50 }, { days: 0, percent: 0 }]).ok);   // duplicate days
  assert.ok(!tryTiers([{ days: 7, percent: 150 }, { days: 0, percent: 0 }]).ok);
  assert.ok(!tryTiers([]).ok);
});

// ---------- other channels ----------
const clearEnv = () => { for (const k of ['WA_TOKEN', 'WA_PHONE_ID', 'WA_OWNER', 'WA_DESK', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_OWNER', 'TELEGRAM_DESK', 'CALLMEBOT_OWNER', 'CALLMEBOT_DESK', 'TERMII_API_KEY', 'TERMII_SENDER_ID', 'TERMII_BASE_URL', 'TERMII_CHANNEL']) delete process.env[k]; };
const saved = { ...process.env };
const restore = () => { clearEnv(); Object.assign(process.env, saved); };
const { targets, render } = await import('../functions/lib/channels.js');

test('channels: Telegram + CallMeBot for staff, SMS for the guest, with no Meta setup at all', async () => {
  clearEnv();
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'tg', TELEGRAM_OWNER: '111', TELEGRAM_DESK: '222,-100333', CALLMEBOT_OWNER: '08012345670:KEYA', CALLMEBOT_DESK: '2348012345671:KEYB',
    TERMII_API_KEY: 'tk', TERMII_SENDER_ID: 'UloStay', TERMII_BASE_URL: 'https://api.ng.termii.com/' });
  try {
    globalThis.fetch = async (url, o = {}) => {
      calls.push({ url: String(url), body: o.body ? JSON.parse(o.body) : null });
      if (String(url).includes('api.telegram.org')) return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 });
      if (String(url).includes('callmebot')) return new Response('<p>Message queued. You will receive it in a few seconds</p>', { status: 200 });
      if (String(url).includes('termii')) return new Response(JSON.stringify({ code: 'ok', message_id: 'm1' }), { status: 200 });
      return new Response('{}', { status: 200 });
    };
    await notifyDesk({ ...B, event: 'paid' });
    const tg = calls.filter(c => c.url.includes('api.telegram.org')), cb = calls.filter(c => c.url.includes('callmebot')), sms = calls.filter(c => c.url.includes('termii'));
    assert.deepEqual(tg.map(c => c.body.chat_id).sort(), ['-100333', '111', '222']);       // owner + desk, each chat once
    assert.match(tg[0].body.text, /^Ulõ: .*ULO-K4M9TX/);
    assert.equal(cb.length, 2); assert.ok(cb.every(c => /phone=234801234567[01]&/.test(c.url) && /apikey=KEY[AB]/.test(c.url)));   // local 080... became 234...
    assert.equal(sms.length, 1); assert.equal(sms[0].body.to, '2348012345678'); assert.equal(sms[0].body.channel, 'dnd'); assert.equal(sms[0].body.from, 'UloStay');
    assert.ok(!/[^\x20-\x7E]/.test(sms[0].body.sms), 'SMS must be plain ASCII to stay one segment');
    assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0);       // Meta never called
    assert.equal(state.nlog.length, 6); assert.ok(state.nlog.every(r => r.status === 'sent'));
    assert.deepEqual([...new Set(state.nlog.map(r => r.channel))].sort(), ['callmebot', 'sms', 'telegram']);
  } finally { restore(); }
});
test('channels: guest uses WhatsApp when the Cloud API is set up, SMS only when it is not', () => {
  clearEnv(); Object.assign(process.env, { TERMII_API_KEY: 'tk', TERMII_SENDER_ID: 'Ulo', TERMII_BASE_URL: 'https://t' });
  try {
    assert.deepEqual(targets('guest', '2348012345678'), [{ channel: 'sms', to: '2348012345678' }]);
    Object.assign(process.env, { WA_TOKEN: 't', WA_PHONE_ID: '1' });
    assert.deepEqual(targets('guest', '2348012345678'), [{ channel: 'whatsapp', to: '2348012345678' }]);
    assert.deepEqual(targets('guest', ''), []);
  } finally { restore(); }
});
test('channels: a bad CallMeBot answer or a Telegram refusal is logged, retried only when worth it', async () => {
  clearEnv(); Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'tg', TELEGRAM_DESK: '222', CALLMEBOT_DESK: '2348012345671:KEYB' });
  try {
    globalThis.fetch = async url => String(url).includes('telegram') ? new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked' }), { status: 403 })
      : new Response('<b>APIKey is invalid or the phone is not registered</b>', { status: 200 });
    await notifyDesk({ ...B, event: 'request' });
    assert.deepEqual(state.nlog.map(r => r.status).sort(), ['dead', 'dead']);              // permanent refusals are not retried
    reset(); globalThis.fetch = async () => new Response('x', { status: 503 });
    await notifyDesk({ ...B, event: 'request' });
    assert.deepEqual(state.nlog.map(r => r.status), ['failed', 'failed']);                 // outages are retried
    globalThis.fetch = async url => String(url).includes('telegram') ? new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }) : new Response('queued', { status: 200 });
    assert.equal(await retryFailed(createClient()), 2); assert.ok(state.nlog.every(r => r.status === 'sent'));   // retry goes out on the SAME channel
  } finally { restore(); }
});
test('channels: nothing configured means skipped, never an error', async () => {
  clearEnv();
  try { await notifyDesk({ ...B, event: 'paid' }); assert.ok(state.nlog.length === 1 && state.nlog[0].status === 'skipped'); } finally { restore(); }
});
test('render: plain text version of a template', () => {
  assert.match(render('ulo_daily_digest', ['Sat 20 Dec', 'Ada (Sanctuary)', 'None', 'Nothing needs attention.']), /Sat 20 Dec.*Ada \(Sanctuary\)/);
});
