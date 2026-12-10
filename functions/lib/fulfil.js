// After a verified payment: re-check Veurion, then create the confirmed booking. Never throws.
import { searchStay, createStay } from './veurion.js';

export async function fulfilStay(db, b) {
  const { data: claimed } = await db.rpc('claim_fulfilment', { p_ref: b.ref });
  if (!claimed) return { ok: true, skipped: true };   // another run already owns this booking: never book twice
  const { data: q } = await db.from('stay_quotes').select('adults,children').eq('id', b.quote_id).single();
  if (!q) return { ok: false, reason: 'quote_missing' };
  let s;
  for (let i = 0; i < 2 && !s?.status; i++) {
    try { s = await searchStay({ checkin: b.checkin, checkout: b.checkout, adults: q.adults, children: q.children }); }
    catch (e) { console.error('fulfil: veurion search failed', e.message); }
  }
  const view = s?.data?.view_data;
  if (!s) return { ok: false, reason: 'veurion_unreachable' };
  const gone = new Set((view?.unavailable_room_types || []).map(x => String(x.id)));
  const plan = (view?.available_rate_plans || []).find(p => String(p.rate_plan_id) === String(b.rate_plan_id));
  if (!s.status || !plan || gone.has(String(plan.room_type_id))) return { ok: false, reason: 'room_gone' };
  if (Number(plan.average_daily_rate) !== Number(b.rate_adr)) return { ok: false, reason: 'price_changed' };
  let c;
  try { c = await createStay({ plan, viewData: view, companyData: s.data.company_data, guest: { name: b.guest_name, email: b.guest_email, phone: b.guest_phone, notes: b.notes } }); }
  catch (e) { return { ok: false, reason: 'veurion_error: ' + e.message.slice(0, 100) }; }
  if (!c?.status || !c.booking_id) return { ok: false, reason: 'veurion_refused: ' + String(c?.msg || '').slice(0, 120) };
  await db.rpc('set_veurion_booking', { p_ref: b.ref, p_vid: String(c.booking_id) });
  return { ok: true, vid: String(c.booking_id) };
}
