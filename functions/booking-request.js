// POST /api/booking-request  (public)  — a guest asks for a room. Nothing is sold and nothing is charged here.
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed, waNumber, naira } from './lib/http.js';
import { rateLimit, getClientIp } from './lib/rate-limit.js';
import { notifyDesk } from './lib/notify.js';
import { emailRequestReceived } from './lib/email.js';

const ERR = {
  unknown_room: 'That room is not available to request.',
  bad_dates: 'Please check your arrival and departure dates.',
  past_date: 'Arrival date has already passed.',
  too_far: 'We cannot take requests that far ahead yet. Message us on WhatsApp.',
  bad_nights: 'Stays can be 1 to 30 nights. For longer, message us on WhatsApp.',
  too_many_guests: 'That is more guests than this room sleeps. Choose a larger room.',
  too_many_open: 'You already have several open requests. Please wait for our reply or message us on WhatsApp.'
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  const b = readJson(event);
  if (!b) return json(400, { error: 'Invalid request' });

  // Honest browsers leave this empty; bots fill every field. Pretend it worked.
  if (b.website) return json(200, { ok: true, ref: 'ULO-PENDING', token: '' });

  const name = String(b.name || '').trim(), email = String(b.email || '').trim().toLowerCase(), phone = String(b.phone || '').trim();
  const guests = Number(b.guests), roomId = String(b.roomId || '');
  if (name.length < 2 || name.length > 120) return json(400, { error: 'Please enter your full name.', field: 'name' });
  if (!/^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/.test(email)) return json(400, { error: 'Please enter a valid email address.', field: 'email' });
  if (phone.replace(/\D/g, '').length < 10 || phone.length > 40) return json(400, { error: 'Please enter a phone number with at least 10 digits.', field: 'phone' });
  if (!Number.isInteger(guests) || guests < 1) return json(400, { error: 'Please choose the number of guests.', field: 'guests' });
  if (!ISO.test(b.checkin || '') || !ISO.test(b.checkout || '')) return json(400, { error: ERR.bad_dates });

  const utm = {};
  if (b.utm && typeof b.utm === 'object') for (const [k, v] of Object.entries(b.utm).slice(0, 8)) if (/^utm_[a-z]+$/.test(k)) utm[k] = String(v).slice(0, 80);

  const db = getDb();
  const ip = getClientIp(event);
  if (!(await rateLimit(db, ip, 'booking-request', 5, 10)) || !(await rateLimit(db, ip, 'booking-request-day', 20, 1440)))
    return json(429, { error: 'Too many requests. Please try again shortly or message us on WhatsApp.' });

  // price, dates and guest limits are all re-checked inside the database; the browser's total is ignored
  const { data, error } = await db.rpc('create_booking_request', {
    p_room_id: roomId, p_checkin: b.checkin, p_checkout: b.checkout, p_guests: guests,
    p_name: name, p_email: email, p_phone: phone, p_notes: b.notes ? String(b.notes) : null, p_utm: utm
  });
  if (error || !data) { console.error('create_booking_request failed', error); return json(500, { error: 'We could not save your request. Please message us on WhatsApp.' }); }
  if (!data.success) return json(400, { error: ERR[data.error] || 'We could not take that request.' });

  if (!data.duplicate) {
    const room = data.room_name || roomId;
    const info = { ref: data.ref, room, checkin: b.checkin, checkout: b.checkout, nights: data.nights, amount_kobo: data.amount_kobo };
    await Promise.allSettled([
      emailRequestReceived({ ...info, name, email }),
      notifyDesk({ event: 'request', ...info, guests, guest_name: name, guest_phone: phone, guest_wa: waNumber(phone), notes: b.notes ? String(b.notes).slice(0, 200) : '', source: utm.utm_source || 'direct' })
    ]);
  }
  return json(200, { ok: true, ref: data.ref, token: data.token, amountText: naira(data.amount_kobo), duplicate: !!data.duplicate });
};
