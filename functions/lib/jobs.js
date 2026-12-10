// Scheduled work that runs inside the 15-minute job: arrival reminders and the morning summary.
// Both are safe to run many times a day: reminders are claimed in the database (once per booking),
// and the digest checks notification_log so it goes out once per Lagos day.
import { notifyDesk } from './notify.js';
import { emailReminder } from './email.js';
import { waNumber } from './http.js';
import { currentContent } from './site-config.js';
import { lagosToday } from './refund.js';

const lagos = (now = Date.now()) => new Date(now + 36e5);          // Lagos is UTC+1, no daylight saving
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);
const pretty = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// From 10:00 Lagos time, remind every guest who arrives tomorrow.
export async function runReminders(db, now = Date.now()) {
  if (lagos(now).getUTCHours() < 10) return 0;
  const tomorrow = addDays(lagosToday(now), 1);
  const { data } = await db.rpc('claim_arrival_reminders', { p_date: tomorrow });
  if (!data?.length) return 0;
  const S = (await currentContent(db)).site || {};
  const contact = `${[S.street, S.locality].filter(Boolean).join(', ')}, Lagos, ${S.phoneText || ''}.`.replace(/\s+,/g, ',');
  for (const r of data) {
    const info = { ref: r.ref, room: r.room, checkin: r.checkin, checkout: r.checkout, nights: r.nights };
    await Promise.allSettled([
      emailReminder({ ...info, name: r.guest_name, email: r.guest_email }),
      notifyDesk({ event: 'arrival_reminder', ...info, guest_name: r.guest_name, guest_wa: waNumber(r.guest_phone), checkin_time: S.checkIn || '14:00', contact })
    ]);
  }
  return data.length;
}

// From 07:00 Lagos time, send the owner and front desk one summary per day.
export async function runDigest(db, now = Date.now()) {
  const l = lagos(now);
  if (l.getUTCHours() < 7) return false;
  const today = lagosToday(now);
  const startUtc = new Date(Date.parse(today) - 36e5).toISOString();     // 00:00 Lagos in UTC
  const { data: done } = await db.from('notification_log').select('id').eq('event', 'digest').gte('created_at', startUtc).limit(1);
  if (done?.length) return false;
  const { data: d } = await db.rpc('daily_digest', { p_date: today });
  if (!d) return false;
  const need = [];
  if (d.needs_review) need.push(`${d.needs_review} payment${d.needs_review > 1 ? 's' : ''} to check`);
  if (d.refunds_due) need.push(`${d.refunds_due} refund${d.refunds_due > 1 ? 's' : ''} due`);
  if (d.requests) need.push(`${d.requests} request${d.requests > 1 ? 's' : ''} waiting`);
  try {
    const { count: dead } = await db.from('notification_log').select('id', { count: 'exact', head: true }).eq('status', 'dead').gte('created_at', new Date(now - 864e5).toISOString());
    if (dead) need.push(`${dead} message${dead > 1 ? 's' : ''} failed to send, see the Messages tab on the staff page`);
  } catch { /* the summary still goes out */ }
  await notifyDesk({ event: 'digest', date: pretty(today), arrivals: (d.arrivals || []).join('; '), departures: (d.departures || []).join('; '), attention: need.join(', ') });
  return true;
}
