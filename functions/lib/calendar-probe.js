// Per-night availability from Veurion one-night searches, cached 10 minutes in calendar_nights.
import { searchStay } from './veurion.js';
const TTL_MS = 600000;
const KEYS = ['available_rooms','rooms_available','available_room_count','available_count','units_left','rooms_left'];
const nextDay = d => new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);

export function parseNight(v) {
  const view = v?.data?.view_data || {}, gone = new Set((view.unavailable_room_types || []).map(x => String(x.id))), out = new Map();
  for (const p of (v?.status && view.available_rate_plans) || []) {
    const t = String(p.room_type_id);
    if (p.is_shown_in_online_booking_engine === '0' || gone.has(t)) continue;
    const k = KEYS.find(k => p[k] !== undefined && p[k] !== null && p[k] !== '' && Number.isFinite(Number(p[k])));
    out.set(t, { t, a: Math.max(Number(p.max_adults) || 1, out.get(t)?.a || 0), n: k && Number(p[k]) > 0 ? Number(p[k]) : out.get(t)?.n ?? null });
  }
  return [...out.values()];   // sold out = listed in unavailable_room_types, the same rule as the room search
}

export function classify(rooms, { adults = 1, roomType = null } = {}) {
  if (!Array.isArray(rooms)) return { s: 'unknown', n: null };
  const fit = rooms.filter(r => r.a >= adults && (!roomType || String(r.t) === String(roomType)));
  if (!fit.length) return { s: 'full', n: 0 };
  const left = fit.every(r => r.n != null) ? fit.reduce((s, r) => s + r.n, 0) : null;
  const low = left !== null ? left <= 2 : !roomType && fit.length <= 2;
  return { s: low ? 'low' : 'open', n: left };
}

async function probeNight(night) {
  const v = await searchStay({ checkin: night, checkout: nextDay(night), adults: 1, children: 0 });
  if (v?.status === false && /sold out|fully booked|no rooms? (are )?available/i.test(String(v.msg || ''))) return [];
  if (!v?.status) throw new Error('Veurion search failed');   // never cache an error as "sold out"
  return parseNight(v);
}

export async function nightsFor(db, nights, { budgetMs = 8000, probe = probeNight } = {}) {
  const out = {}, start = Date.now(), fresh = [];
  const { data } = await db.from('calendar_nights').select('night,rooms').in('night', nights).gte('fetched_at', new Date(start - TTL_MS).toISOString());
  for (const r of data || []) out[r.night] = r.rooms;
  let failed = 0;
  const todo = nights.filter(n => !out[n]);
  const worker = async () => {
    while (todo.length && Date.now() - start < budgetMs) {
      const night = todo.shift();
      try { out[night] = await probe(night); fresh.push({ night, rooms: out[night], fetched_at: new Date().toISOString() }); }
      catch (e) { console.error('calendar probe', night, e.message); if (++failed >= 5) todo.length = 0; }
    }
  };
  // each call can take 15s, so stop waiting at the function's time budget
  let timer;
  await Promise.race([Promise.all(Array.from({ length: 6 }, worker)), new Promise(r => { timer = setTimeout(r, budgetMs); })]);
  clearTimeout(timer);
  if (fresh.length) await db.from('calendar_nights').upsert(fresh, { onConflict: 'night' });
  return out;
}
