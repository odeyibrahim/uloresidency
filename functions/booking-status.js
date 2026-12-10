// GET /api/booking-status?ref=ULO-XXXXXX&t=<token>  — the guest's own status page. The token is the key.
import { getDb } from './lib/db.js';
import { json } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';

export const handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method not allowed' });
  const q = event.queryStringParameters || {};
  if (!/^ULO-[A-Z0-9]{6}$/.test(q.ref || '') || !/^[a-f0-9]{64}$/.test(q.t || '')) return json(404, { error: 'not_found' });
  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'booking-status', 60, 10))) return json(429, { error: 'Too many requests' });
  const { data, error } = await db.rpc('get_booking_status', { p_ref: q.ref, p_token: q.t });
  if (error) return json(500, { error: 'Try again shortly' });
  if (data?.error) return json(404, { error: 'not_found' });
  return json(200, data);
};
