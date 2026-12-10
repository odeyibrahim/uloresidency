// Every way a message can leave the site. Each sender never throws and returns the same shape:
//   { ok:true, id } | { ok:false, skipped:true, error } | { ok:false, retry:true|false, error }
// retry=true means worth trying again later (timeout, 429, 5xx). retry=false means the provider said no.
import { sendTemplate, numbers, clean, configured as cloudConfigured } from './whatsapp.js';
import { TEMPLATES } from './templates.js';

const list = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
const short = e => String(e && e.message || e).slice(0, 200);
const fail = (status, msg) => ({ ok: false, retry: status === 429 || status >= 500, error: `${status} ${msg || ''}`.trim().slice(0, 200) });

// The plain-text version of a template (what Telegram, CallMeBot and SMS send).
export const render = (template, params) => TEMPLATES[template].body.replace(/\{\{(\d+)\}\}/g, (_, i) => clean(params[i - 1]));

// ---------- Telegram (official Bot API: free, no approval) ----------
// TELEGRAM_BOT_TOKEN from @BotFather. TELEGRAM_OWNER / TELEGRAM_DESK: chat ids (a person, or a group the bot was added to), comma-separated.
export const telegramConfigured = () => !!process.env.TELEGRAM_BOT_TOKEN;
export async function sendTelegram({ to, text }) {
  if (!telegramConfigured()) return { ok: false, skipped: true, error: 'TELEGRAM_BOT_TOKEN not set' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: to, text: 'Ulõ: ' + text, disable_web_page_preview: true })
    });
    const j = await res.json().catch(() => ({}));
    return res.ok && j.ok ? { ok: true, id: String(j.result?.message_id || '') } : fail(res.status, j.description);
  } catch (e) { return { ok: false, retry: true, error: short(e) }; }
}

// ---------- CallMeBot (free WhatsApp messages to people who activated it themselves) ----------
// Each person saves +34 623 78 64 49, sends it "I allow callmebot to send me messages." and gets an apikey.
// CALLMEBOT_OWNER / CALLMEBOT_DESK = "2348012345678:APIKEY,2348098765432:APIKEY". Free tier is for personal use; it cannot message guests or groups.
export const callmebotList = s => list(s).map(x => { const [p, ...k] = x.split(':'); return { phone: numbers(p)[0], key: k.join(':').trim() }; }).filter(x => x.phone && x.key);
export const callmebotKey = phone => callmebotList([process.env.CALLMEBOT_OWNER, process.env.CALLMEBOT_DESK].filter(Boolean).join(',')).find(x => x.phone === phone)?.key;
export async function sendCallMeBot({ to, text }) {
  const key = callmebotKey(to);
  if (!key) return { ok: false, skipped: true, error: 'no CallMeBot apikey for this number' };
  try {
    const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(to)}&text=${encodeURIComponent('Ulõ: ' + text)}&apikey=${encodeURIComponent(key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const body = (await res.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (res.ok && !/error|invalid|wrong|not (found|registered|allowed)|blocked|banned/i.test(body)) return { ok: true, id: '' };
    return fail(res.ok ? 400 : res.status, body.slice(0, 120));
  } catch (e) { return { ok: false, retry: true, error: short(e) }; }
}

// ---------- Termii SMS (guests, when the WhatsApp Cloud API is not used) ----------
// TERMII_API_KEY, TERMII_SENDER_ID (3 to 11 letters, registered with Termii), TERMII_BASE_URL (shown on your Termii dashboard),
// TERMII_CHANNEL: "dnd" (recommended for transactional messages; Termii must enable it) or "generic".
export const smsConfigured = () => !!(process.env.TERMII_API_KEY && process.env.TERMII_SENDER_ID && process.env.TERMII_BASE_URL);
const plainSms = t => t.replace(/₦/g, 'NGN ').replace(/[õÕ]/g, m => (m === 'õ' ? 'o' : 'O')).replace(/[^\x20-\x7E]/g, ' ').replace(/\s{2,}/g, ' ');   // keeps each SMS at 160 characters
export async function sendSms({ to, text }) {
  if (!smsConfigured()) return { ok: false, skipped: true, error: 'TERMII_* not set' };
  try {
    const res = await fetch(String(process.env.TERMII_BASE_URL).replace(/\/+$/, '') + '/api/sms/send', {
      method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: process.env.TERMII_API_KEY, to, from: process.env.TERMII_SENDER_ID, sms: plainSms(text), type: 'plain', channel: process.env.TERMII_CHANNEL || 'dnd' })
    });
    const j = await res.json().catch(() => ({}));
    return res.ok && String(j.code || '').toLowerCase() === 'ok' ? { ok: true, id: String(j.message_id || '') } : fail(res.ok ? 400 : res.status, j.message);
  } catch (e) { return { ok: false, retry: true, error: short(e) }; }
}

// ---------- who gets a message, on which channel ----------
// aud: owner | desk | both | guest. Staff can be reached on several channels at once; the same chat is never messaged twice.
export function targets(aud, guestNumber) {
  const T = [], seen = new Set();
  const add = (channel, to) => { const k = channel + ':' + to; if (to && !seen.has(k)) { seen.add(k); T.push({ channel, to }); } };
  if (aud === 'guest') {
    if (guestNumber) add(smsConfigured() && !cloudConfigured() ? 'sms' : 'whatsapp', guestNumber);
    return T;
  }
  for (const a of aud === 'both' ? ['OWNER', 'DESK'] : [aud.toUpperCase()]) {
    list(process.env['TELEGRAM_' + a]).forEach(id => add('telegram', id));
    callmebotList(process.env['CALLMEBOT_' + a]).forEach(c => add('callmebot', c.phone));
    numbers(process.env['WA_' + a]).forEach(n => add('whatsapp', n));
  }
  return T;
}

export async function sendOne(channel, { to, template, params }) {
  if (channel === 'whatsapp') return sendTemplate({ to, template, params });
  const text = render(template, params);
  if (channel === 'telegram') return sendTelegram({ to, text });
  if (channel === 'callmebot') return sendCallMeBot({ to, text });
  if (channel === 'sms') return sendSms({ to, text });
  return { ok: false, retry: false, error: 'unknown channel ' + channel };
}
