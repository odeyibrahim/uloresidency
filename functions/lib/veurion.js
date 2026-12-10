// Veurion (TravelHub247) booking API adapter. The API key never leaves the server.
// Veurion wants PHP-style nested form fields: view_data[available_rate_plans][0][rate_plan_id]=1
const BASE = 'https://app.travelhub247.com/api/v2';

function flatten(v, prefix, out) {
  if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}[${k}]` : k, out);
  } else if (v !== undefined && v !== null) out.append(prefix, String(v));
}

// Business failures come back as HTTP 200 with {status:false}. The caller must check j.status.
export async function vCall(path, fields) {
  const key = process.env.VEURION_API_KEY;
  if (!key) throw new Error('VEURION_API_KEY is not set');
  const body = new URLSearchParams();
  flatten({ company_id: process.env.VEURION_COMPANY_ID || '11', ...fields }, '', body);
  const res = await fetch(`${BASE}/${path}`, {
    method: 'POST', body, signal: AbortSignal.timeout(15000),
    headers: { 'X-API-KEY': key, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  if (res.status === 401) throw new Error('Veurion rejected the API key');
  return res.json().catch(() => ({ status: false, msg: 'Unreadable answer from Veurion' }));
}

export const searchStay = ({ checkin, checkout, adults, children }) =>
  vCall('booking/check_room_type_availability', { start_date: checkin, end_date: checkout, adult_count: adults, children_count: children });

// Pass back the SAME view_data and company_data that the search returned for these dates.
export const createStay = ({ plan, viewData, companyData, guest, confirmed = true }) =>
  vCall('booking/create_booking', {
    rate_plan_id: plan.rate_plan_id, average_daily_rate: plan.average_daily_rate,
    booking_engine_booking_status: confirmed ? 1 : 0, send_confirmation_email: 0,
    form_data: { customer_name: guest.name, email: guest.email, phone: guest.phone, special_requests: guest.notes || '' },
    view_data: viewData, company_data: companyData
  });

// Veurion room_type_id -> the id this site uses (from the first real response, company 11).
export const ROOM_MAP = { 16: 'comfort', 17: 'super', 18: 'studio', 19: 'oneroom', 20: 'poolview', 21: 'twobed' };
