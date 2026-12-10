// POST /api/availability {checkin, checkout, adults, children} -> live rooms and rates from Veurion.
// The full Veurion payload is kept in Supabase (stay_quotes) because create_booking must reuse it.
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed, naira } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';
import { searchStay, ROOM_MAP } from './lib/veurion.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  const b = readJson(event);
  if (!b || !ISO.test(b.checkin || '') || !ISO.test(b.checkout || '')) return json(400, { error: 'Please check your dates.' });
  const adults = Number(b.adults), children = Number(b.children || 0);
  const nights = Math.round((Date.parse(b.checkout) - Date.parse(b.checkin)) / 864e5);
  const today = new Date(Date.now() + 36e5).toISOString().slice(0, 10);   // Lagos is UTC+1
  if (b.checkin < today || nights < 1 || nights > 30) return json(400, { error: 'Stays can be 1 to 30 nights, starting today or later.' });
  if (!Number.isInteger(adults) || adults < 1 || adults > 8 || !Number.isInteger(children) || children < 0 || children > 6)
    return json(400, { error: 'Please check the number of guests.' });

  const db = getDb();
  if (!(await rateLimit(db, getClientIp(event), 'availability', 30, 10))) return json(429, { error: 'Too many searches. Please wait a few minutes.' });

  let v;
  try { v = await searchStay({ checkin: b.checkin, checkout: b.checkout, adults, children }); }
  catch (e) { console.error('availability: veurion failed', e.message); return json(502, { error: 'Live availability is unavailable. Please message us on WhatsApp.' }); }
  if (!v.status) return json(200, { ok: true, rooms: [], message: v.msg || 'No rooms available on those dates.' });

  const view = v.data?.view_data || {};
  // Veurion lists EVERY plan in available_rate_plans and names the sold-out room types separately. Drop those.
  const gone = new Set((view.unavailable_room_types || []).map(x => String(x.id)));
  const plans = (view.available_rate_plans || []).filter(p => p.is_shown_in_online_booking_engine !== '0' && !gone.has(String(p.room_type_id)));
  const { data: q, error } = await db.from('stay_quotes').insert({
    checkin: b.checkin, checkout: b.checkout, adults, children, view_data: view, company_data: v.data?.company_data || {}
  }).select('id').single();
  if (error || !q) { console.error('availability: could not save quote', error); return json(500, { error: 'Please try again.' }); }

  return json(200, {
    ok: true, quote: q.id, nights,
    rooms: plans.map(p => ({
      siteRoomId: ROOM_MAP[p.room_type_id] || null, maxAdults: Number(p.max_adults), ratePlanId: p.rate_plan_id, roomTypeId: p.room_type_id, name: p.room_type_name, plan: p.rate_plan_name,
      description: p.description || '', images: p.images || null,
      nightly: Number(p.average_daily_rate), estimate: Number(p.average_daily_rate) * nights,
      nightlyText: naira(Number(p.average_daily_rate) * 100), estimateText: naira(Number(p.average_daily_rate) * nights * 100)
    }))
  });
};
