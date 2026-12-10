// VEURION_API_KEY=... node scripts/veurion-fields.mjs 2027-01-15 2027-01-16   (shows whether Veurion sends room counts)
import { searchStay } from '../functions/lib/veurion.js';
const [checkin, checkout] = process.argv.slice(2);
const v = await searchStay({ checkin, checkout, adults: 1, children: 0 });
const view = v.data?.view_data || {};
console.log({ status: v.status, msg: v.msg, viewKeys: Object.keys(view), plan: view.available_rate_plans?.[0], unavailable: view.unavailable_room_types });
