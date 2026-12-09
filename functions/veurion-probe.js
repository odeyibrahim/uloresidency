// GET /api/veurion-probe?checkin=2026-12-20&checkout=2026-12-21&adults=2&children=0[&calc=1]
// Staff-only test page. Shows Veurion's raw answer so rooms can be mapped without Postman.
// The API key is never included in the output. Delete this file once the rooms are mapped.
import { json } from './lib/http.js';
import { staffFrom } from './lib/staff-auth.js';
import { vCall, searchStay } from './lib/veurion.js';

export const handler = async (event) => {
  if (!staffFrom(event)) return json(401, { error: 'Sign in at /staff.html first, then open this link again.' });
  const q = event.queryStringParameters || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.checkin || '') || !/^\d{4}-\d{2}-\d{2}$/.test(q.checkout || ''))
    return json(400, { error: 'Use ?checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&adults=2' });
  try {
    const search = await searchStay({ checkin: q.checkin, checkout: q.checkout, adults: Number(q.adults) || 2, children: Number(q.children) || 0 });
    const out = { search };
    const plan = search?.data?.view_data?.available_rate_plans?.[0];
    if (q.calc && plan) out.charge_calculation = await vCall('booking/booking_engine_charge_calculation', { rate_plan_id: plan.rate_plan_id, data: search.data.view_data });
    return json(200, out);
  } catch (e) { return json(502, { error: e.message }); }
};
