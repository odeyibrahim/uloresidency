// POST /api/track {sid, event, room?}  (public, same-origin). Anonymous funnel counts only: no personal data is accepted.
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';

export const EVENTS = ['search', 'results', 'pick_room', 'details', 'pay_start', 'pay_later', 'confirmed'];

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  const b = readJson(event);
  if (!b || !/^[a-z0-9]{8,40}$/.test(String(b.sid || '')) || !EVENTS.includes(b.event)) return json(400, { error: 'Invalid' });
  const room = /^[a-z]{2,20}$/.test(String(b.room || '')) ? b.room : null;
  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'track', 120, 10))) return json(429, { error: 'Slow down' });
  try { await db.from('funnel_events').insert({ sid: b.sid, event: b.event, room }); } catch (e) { console.error('track failed', e.message); }
  return json(200, { ok: true });
};
