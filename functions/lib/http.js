// Small shared helpers for every function.
const MAX_BODY = 20000;

export function json(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
    body: JSON.stringify(body)
  };
}

export function readJson(event) {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  if (!raw || raw.length > MAX_BODY) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

export function header(event, name) {
  const h = event.headers || {};
  return h[name] ?? h[name.toLowerCase()] ?? h[name.replace(/(^|-)(\w)/g, (m, a, b) => a + b.toUpperCase())] ?? '';
}

function norm(u) { return String(u || '').trim().replace(/\/+$/, '').toLowerCase(); }

// Same-origin check for browser calls. SITE_URL may hold several origins, comma-separated.
export function originAllowed(event) {
  const allowed = String(process.env.SITE_URL || '').split(',').map(norm).filter(Boolean);
  if (!allowed.length) return false;                       // fail closed, loudly
  const origin = norm(header(event, 'Origin'));
  return !!origin && allowed.includes(origin);
}

export function siteUrl() { return String(process.env.SITE_URL || '').split(',')[0].trim().replace(/\/+$/, ''); }

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const naira = kobo => '₦' + Math.round(Number(kobo) / 100).toLocaleString('en-NG');

// Nigerian-friendly E.164 digits for WhatsApp ("0801…" -> "234801…"). Returns '' when it does not look valid.
export function waNumber(phone) {
  let d = String(phone || '').replace(/[^\d]/g, '');
  if (/^0\d{10}$/.test(d)) d = '234' + d.slice(1);
  return /^\d{11,15}$/.test(d) ? d : '';
}
