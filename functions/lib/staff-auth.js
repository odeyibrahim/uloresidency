// Staff sign-in: one shared password (STAFF_PASSWORD) trades for a signed, httpOnly, 12-hour cookie.
// The cookie cannot be read by page scripts, and every state-changing call also passes an Origin check.
import crypto from 'node:crypto';
import { header } from './http.js';

const COOKIE = 'ulo_staff';
const TTL = 12 * 3600;

const sign = v => crypto.createHmac('sha256', process.env.STAFF_SESSION_SECRET || '').update(v).digest('hex');
function eq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function passwordOk(pw) {
  const real = process.env.STAFF_PASSWORD || '';
  if (real.length < 12 || (process.env.STAFF_SESSION_SECRET || '').length < 32) return false;   // refuse weak config
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(pw), h(real));
}

export function sessionCookie(name = 'front-desk') {
  const exp = Math.floor(Date.now() / 1000) + TTL;
  const payload = Buffer.from(JSON.stringify({ n: String(name).slice(0, 40), exp })).toString('base64url');
  return `${COOKIE}=${payload}.${sign(payload)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${TTL}`;
}
export const clearCookie = () => `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;

// returns the staff name, or null
export function staffFrom(event) {
  if (!process.env.STAFF_SESSION_SECRET) return null;
  const m = header(event, 'Cookie').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='));
  if (!m) return null;
  const [payload, sig] = decodeURIComponent(m.slice(COOKIE.length + 1)).split('.');
  if (!payload || !sig || !eq(sig, sign(payload))) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return p.exp > Date.now() / 1000 ? p.n : null;
  } catch { return null; }
}
