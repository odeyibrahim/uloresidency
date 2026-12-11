// POST /api/staff-login {password, name?}  →  sets the staff cookie.   DELETE → signs out.
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';
import { passwordOk, sessionCookie, clearCookie } from './lib/staff-auth.js';

export const handler = async (event) => {
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  if (event.httpMethod === 'DELETE') return json(200, { ok: true }, { 'Set-Cookie': clearCookie() });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'staff-login', 8, 15))) return json(429, { error: 'Too many attempts. Wait 15 minutes.' });
  const b = readJson(event);
  if (!b || !passwordOk(String(b.password || ''))) return json(401, { error: 'Wrong password' });
  return json(200, { ok: true }, { 'Set-Cookie': sessionCookie(String(b.name || 'front-desk').replace(/[^\w .-]/g, '').trim() || 'front-desk') });
};
