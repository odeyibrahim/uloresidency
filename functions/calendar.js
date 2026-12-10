// GET /api/calendar?from=YYYY-MM-DD&days=31&adults=2&room=comfort  (public, read-only, rate-limited)
import { getDb } from './lib/db.js';
import { json } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';
import { ROOM_MAP } from './lib/veurion.js';
import { nightsFor, classify } from './lib/calendar-probe.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method not allowed' });
  const q = event.queryStringParameters || {};
  const today = new Date(Date.now() + 36e5).toISOString().slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') && q.from > today ? q.from : today;
  const roomType = q.room ? Object.keys(ROOM_MAP).find(k => ROOM_MAP[k] === q.room) : null;
  const start = Date.parse(from);
  if ((q.room && !roomType) || !(start < Date.now() + 550 * 864e5)) return json(400, { error: 'Invalid request' });
  const days = Math.max(1, Math.min(45, parseInt(q.days, 10) || 31)), adults = Math.max(1, Math.min(8, parseInt(q.adults, 10) || 1));
  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'calendar', 60, 10))) return json(429, { error: 'Please wait a moment.' });
  const list = Array.from({ length: days }, (_, i) => new Date(start + i * 864e5).toISOString().slice(0, 10));
  try {
    const got = await nightsFor(db, list);
    return json(200, { ok: true, nights: Object.fromEntries(list.map(n => [n, classify(got[n], { adults, roomType })])), partial: list.some(n => !got[n]) });
  } catch (e) { console.error('calendar', e.message); return json(502, { error: 'Live availability is unavailable right now.' }); }
};
