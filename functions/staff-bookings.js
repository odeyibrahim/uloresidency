// Staff console API.   GET  /api/staff-bookings?status=requested   → list
//                      POST /api/staff-bookings {action, ref, ...} → approve | decline | resolve | booked_by_hand | cancel_preview | cancel | refund | mark_refunded
import { getDb } from './lib/db.js';
import { json, readJson, originAllowed, siteUrl, waNumber } from './lib/http.js';
import { staffFrom } from './lib/staff-auth.js';
import { initialize, refund as paystackRefund } from './lib/paystack.js';
import { refundFor } from './lib/refund.js';
import { currentContent } from './lib/site-config.js';
import { notifyDesk } from './lib/notify.js';
import { emailPayLink, emailDeclined, emailCancelled, emailRefund, emailPaid } from './lib/email.js';

const STATUSES = ['requested', 'approved', 'paid', 'needs_review', 'declined', 'expired', 'refund_due', 'cancelled', 'refunded'];

export const handler = async (event) => {
  const staff = staffFrom(event);
  if (!staff) return json(401, { error: 'Sign in required' });
  const db = getDb();

  if (event.httpMethod === 'GET') {
    if ((event.queryStringParameters || {}).view === 'messages') {      // messages that failed to send in the last 7 days
      const since = new Date(Date.now() - 7 * 864e5).toISOString();
      const { data, error } = await db.from('notification_log').select('id,event,ref,channel,to_number,template,status,attempts,error,created_at')
        .in('status', ['failed', 'dead']).gte('created_at', since).order('created_at', { ascending: false }).limit(100);
      if (error) return json(500, { error: 'Could not load messages' });
      return json(200, { staff, messages: (data || []).filter(m => ['failed', 'dead'].includes(m.status)).map(m => ({ ...m, to_number: '…' + String(m.to_number || '').slice(-4) })) });
    }
    if ((event.queryStringParameters || {}).view === 'funnel') {       // anonymous booking funnel, last 30 days
      const { data, error } = await db.rpc('funnel_summary', { p_days: 30 });
      if (error) return json(500, { error: 'Could not load the funnel. Did you run schema/011-funnel.sql?' });
      const since = new Date(Date.now() - 30 * 864e5).toISOString();
      const { count } = await db.from('booking_requests').select('id', { count: 'exact', head: true }).eq('status', 'paid').gte('paid_at', since);
      const order = ['search', 'results', 'pick_room', 'details', 'pay_start', 'pay_later', 'confirmed'];
      return json(200, { days: 30, steps: order.map(e => ({ event: e, visitors: Number(data?.[e] || 0) })), paid_bookings: count || 0 });
    }
    const status = (event.queryStringParameters || {}).status;
    let q = db.from('booking_requests').select('ref,status,room_id,checkin,checkout,nights,guests,amount_kobo,guest_name,guest_email,guest_phone,notes,pay_url,pay_expires_at,review_reason,decline_reason,created_at,paid_at,paid_amount_kobo,refund_kobo,cancel_reason,veurion_booking_id,quote_id,refunded_at,cancelled_at,rooms(name)')
      .order('created_at', { ascending: false }).limit(150);
    if (STATUSES.includes(status)) q = q.eq('status', status);
    const { data, error } = await q;
    if (error) return json(500, { error: 'Could not load bookings' });
    return json(200, { staff, bookings: data });
  }

  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!originAllowed(event)) return json(403, { error: 'Request origin not allowed' });
  const b = readJson(event);
  if (!b || !/^ULO-[A-Z0-9]{6}$/.test(b.ref || '')) return json(400, { error: 'Invalid request' });

  if (b.action === 'approve') {
    // staff must confirm the nights are blocked in Veurion BEFORE a payment link exists
    if (b.veurionBlocked !== true) return json(400, { error: 'Block the nights in Veurion first, then tick the confirmation box.' });
    const hold = Math.max(15, Math.min(Number(b.holdMinutes) || 120, 1440));
    const { data: a, error } = await db.rpc('approve_booking_request', { p_ref: b.ref, p_staff: staff, p_hold_minutes: hold });
    if (error || !a) return json(500, { error: 'Approval failed. Nothing was sent.' });
    if (!a.success) return json(409, { error: a.error === 'bad_status' ? `This request is already ${a.status}.` : a.error === 'past_date' ? 'Arrival date has passed.' : 'Request not found.' });
    if (a.already_approved) return json(200, { ok: true, pay_url: a.pay_url, note: 'Already approved. The existing link is still valid.' });

    let url;
    try {
      const { data: row } = await db.from('booking_requests').select('status_token').eq('ref', b.ref).single();
      url = await initialize({ email: a.guest_email, amountKobo: a.amount_kobo, reference: a.pay_ref,
        callbackUrl: `${siteUrl()}/status.html?ref=${encodeURIComponent(b.ref)}&t=${row?.status_token || ''}`, metadata: { booking_ref: b.ref } });
    } catch (e) {
      console.error('approve: paystack init failed', b.ref, e.message);
      return json(502, { error: 'Approved, but Paystack could not create the link. Press Approve again to retry.' });
    }
    await db.rpc('set_booking_pay_url', { p_pay_ref: a.pay_ref, p_url: url });

    const { data: full } = await db.from('booking_requests').select('room_id,checkin,checkout,nights,rooms(name)').eq('ref', b.ref).single();
    const info = { ref: b.ref, room: full?.rooms?.name || full?.room_id, checkin: full?.checkin, checkout: full?.checkout, nights: full?.nights };
    const expires_text = new Date(a.pay_expires_at).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    await Promise.allSettled([
      emailPayLink({ ...info, name: a.guest_name, email: a.guest_email, amount_kobo: a.amount_kobo, pay_url: url, expires_text }),
      notifyDesk({ event: 'approved', ...info, amount_kobo: a.amount_kobo, guest_name: a.guest_name, guest_wa: waNumber(a.guest_phone), pay_url: url, expires_text })
    ]);
    return json(200, { ok: true, pay_url: url, expires_text });
  }

  if (b.action === 'decline') {
    const reason = String(b.reason || '').trim();
    if (reason.length < 3) return json(400, { error: 'Add a short reason.' });
    const { data: d, error } = await db.rpc('decline_booking_request', { p_ref: b.ref, p_staff: staff, p_reason: reason });
    if (error || !d) return json(500, { error: 'Could not decline.' });
    if (!d.success) return json(409, { error: `This request is already ${d.status}.` });
    if (!d.already_declined) {
      const { data: full } = await db.from('booking_requests').select('nights,rooms(name)').eq('ref', b.ref).single();
      const info = { ref: b.ref, room: full?.rooms?.name || d.room_id, checkin: d.checkin, checkout: d.checkout, nights: full?.nights };
      await Promise.allSettled([
        emailDeclined({ ...info, name: d.guest_name, email: d.guest_email }),
        // if it had been approved, the nights are blocked in Veurion and must be released
        d.was === 'approved' ? notifyDesk({ event: 'release', ...info, guest_name: d.guest_name }) : null
      ].filter(Boolean));
    }
    return json(200, { ok: true, releaseVeurion: d.was === 'approved' });
  }

  if (b.action === 'resolve') {
    if (b.outcome === 'honour') {   // a website booking is only "honoured" once it exists in Veurion
      const { data: chk } = await db.from('booking_requests').select('quote_id,veurion_booking_id').eq('ref', b.ref).single();
      if (chk?.quote_id && !chk.veurion_booking_id) return json(400, { error: 'This booking is not in Veurion yet. Book it in Veurion, then press "Booked by hand in Veurion" and enter the booking number.' });
    }
    const { data: r, error } = await db.rpc('resolve_booking_review', { p_ref: b.ref, p_staff: staff, p_outcome: b.outcome });
    if (error || !r) return json(500, { error: 'Could not resolve.' });
    if (!r.success) return json(409, { error: 'Only flagged payments can be resolved.' });
    if (b.outcome === 'refund') {   // the owner is told a refund is waiting
      const { data: row } = await db.from('booking_requests').select('ref,guest_name,guest_phone,paid_amount_kobo,amount_kobo').eq('ref', b.ref).single();
      if (row) await notifyDesk({ event: 'refund_due', ref: row.ref, guest_name: row.guest_name, guest_phone: row.guest_phone, refund_kobo: row.paid_amount_kobo || row.amount_kobo });
    }
    return json(200, { ok: true });
  }

  // ---- staff booked a paid website booking in Veurion by hand: save its Veurion number and confirm to the guest ----
  if (b.action === 'booked_by_hand') {
    const { data: k, error } = await db.rpc('mark_booked_by_hand', { p_ref: b.ref, p_staff: staff, p_vid: String(b.veurionBookingId || '').trim() });
    if (error || !k) return json(500, { error: 'Could not save. Nothing was sent.' });
    if (!k.success) {
      const MSG = { bad_id: 'Enter the Veurion booking number (letters, numbers, - or _).', not_found: 'Booking not found.', not_web_booking: 'Only website bookings need this.',
        already_set: 'This booking already has a Veurion number.', amount_mismatch: 'The amount paid does not match this booking. Decide this one with the owner and Paystack.' };
      return json(k.error === 'bad_id' ? 400 : 409, { error: MSG[k.error] || `This booking is ${k.status || 'not in a state that can be changed'}.` });
    }
    const { data: row } = await db.from('booking_requests').select('ref,checkin,checkout,nights,amount_kobo,guest_name,guest_email,guest_phone,notes,guests,rooms(name)').eq('ref', b.ref).single();
    if (row) {
      const info = { ref: row.ref, room: row.rooms?.name, checkin: row.checkin, checkout: row.checkout, nights: row.nights, amount_kobo: row.amount_kobo };
      await Promise.allSettled([emailPaid({ ...info, name: row.guest_name, email: row.guest_email }),
        notifyDesk({ event: 'paid', ...info, guest_name: row.guest_name, guest_phone: row.guest_phone, guest_wa: waNumber(row.guest_phone), guests: row.guests || null, notes: row.notes || '' })]);
    }
    return json(200, { ok: true, veurion_booking_id: k.veurion_booking_id });
  }

  // ---- cancelling a PAID booking and refunding it ----
  const loadPaid = async () => (await db.from('booking_requests')
    .select('ref,status,checkin,checkout,nights,amount_kobo,paid_amount_kobo,guest_name,guest_email,guest_phone,veurion_booking_id,rooms(name)').eq('ref', b.ref).single()).data;

  if (b.action === 'cancel_preview') {   // what the refund policy says, so staff can confirm or change it
    const row = await loadPaid();
    if (!row || row.status !== 'paid') return json(409, { error: 'Only paid bookings can be cancelled.' });
    const paid = row.paid_amount_kobo || row.amount_kobo;
    const tiers = (await currentContent(db)).site?.refundTiers;
    const r = refundFor({ checkin: row.checkin, amountKobo: paid, tiers });
    return json(200, { ok: true, paid_kobo: paid, days: r.days, percent: r.percent, refund_kobo: r.refundKobo, veurion_booking_id: row.veurion_booking_id || null });
  }

  if (b.action === 'cancel') {
    const reason = String(b.reason || '').trim();
    if (reason.length < 3) return json(400, { error: 'Add a short reason.' });
    const row = await loadPaid();
    if (!row) return json(404, { error: 'Booking not found.' });
    if (row.status !== 'paid') return json(409, { error: `This booking is ${row.status}, so it cannot be cancelled here.` });
    const paid = row.paid_amount_kobo || row.amount_kobo;
    const tiers = (await currentContent(db)).site?.refundTiers;
    const policy = refundFor({ checkin: row.checkin, amountKobo: paid, tiers });
    let refundKobo = policy.refundKobo;
    if (b.refundNaira !== undefined && b.refundNaira !== null && b.refundNaira !== '') {      // staff can override the policy amount
      const n = Number(b.refundNaira);
      if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) > paid) return json(400, { error: 'Refund must be between 0 and the amount paid.' });
      refundKobo = Math.round(n * 100);
    }
    const { data: c, error } = await db.rpc('cancel_paid_booking', { p_ref: b.ref, p_staff: staff, p_reason: reason, p_refund_kobo: refundKobo });
    if (error || !c) return json(500, { error: 'Could not cancel. Nothing was sent.' });
    if (!c.success) return json(409, { error: `This booking is ${c.status || 'not found'}, so it cannot be cancelled here.` });
    const info = { ref: b.ref, room: row.rooms?.name, checkin: row.checkin, checkout: row.checkout, nights: row.nights, refund_kobo: c.refund_kobo };
    await Promise.allSettled([
      emailCancelled({ ...info, name: row.guest_name, email: row.guest_email }),
      notifyDesk({ event: 'cancelled', ...info, staff, reason, guest_name: row.guest_name, guest_wa: waNumber(row.guest_phone), veurion_booking_id: c.veurion_booking_id }),
      c.refund_kobo > 0 ? notifyDesk({ event: 'refund_due', ...info, guest_name: row.guest_name, guest_phone: row.guest_phone }) : null
    ].filter(Boolean));
    return json(200, { ok: true, refund_kobo: c.refund_kobo, status: c.refund_kobo > 0 ? 'refund_due' : 'cancelled', veurion_booking_id: c.veurion_booking_id || null });
  }

  if (b.action === 'refund' || b.action === 'mark_refunded') {
    let amount = null;
    if (b.refundNaira !== undefined && b.refundNaira !== null && b.refundNaira !== '') {
      const n = Number(b.refundNaira);
      if (!Number.isFinite(n) || n <= 0) return json(400, { error: 'Enter a refund amount above zero.' });
      amount = Math.round(n * 100);
    }
    let k, error;
    if (b.action === 'mark_refunded') {     // staff already refunded in Paystack: record it (skips the "started recently" guard on purpose)
      const { data: row } = await db.from('booking_requests').select('status,refund_kobo,paid_amount_kobo,amount_kobo,guest_name,guest_email,guest_phone,checkin,checkout,nights').eq('ref', b.ref).single();
      if (!row || row.status !== 'refund_due') return json(409, { error: `This booking is ${row?.status || 'not found'}, so there is nothing to mark.` });
      k = { success: true, amount_kobo: amount ?? row.refund_kobo ?? row.paid_amount_kobo ?? row.amount_kobo, guest_name: row.guest_name, guest_email: row.guest_email, guest_phone: row.guest_phone, checkin: row.checkin, checkout: row.checkout, nights: row.nights };
    } else ({ data: k, error } = await db.rpc('claim_refund', { p_ref: b.ref, p_staff: staff, p_amount_kobo: amount }));
    if (error || !k) return json(500, { error: 'Could not start the refund. Nothing was sent.' });
    if (!k.success) return json(409, { error: k.error === 'in_progress' ? 'A refund was started less than 10 minutes ago. Check Paystack before trying again.' : k.error === 'bad_amount' ? 'That amount is more than was paid.' : `This booking is ${k.status || 'not found'}, so there is nothing to refund.` });
    const full = { ref: b.ref, name: k.guest_name, email: k.guest_email, refund_kobo: k.amount_kobo };
    const finish = async note => {
      const { data: f } = await db.rpc('finish_refund', { p_ref: b.ref, p_staff: staff, p_done: true, p_note: note });
      if (!f?.success) return json(500, { error: 'Refund went through but the booking could not be updated. Mark it refunded by hand.' });
      const { data: row } = await db.from('booking_requests').select('room_id,checkin,checkout,nights,rooms(name)').eq('ref', b.ref).single();
      const info = { ...full, room: row?.rooms?.name, checkin: k.checkin, checkout: k.checkout, nights: k.nights };
      await Promise.allSettled([emailRefund(info), notifyDesk({ event: 'refunded', ref: b.ref, guest_name: k.guest_name, guest_wa: waNumber(k.guest_phone), refund_kobo: k.amount_kobo })]);
      return json(200, { ok: true, refund_kobo: k.amount_kobo });
    };
    if (b.action === 'mark_refunded') return finish('marked refunded by hand');
    const r = await paystackRefund({ transaction: k.txn || k.pay_ref, amountKobo: k.amount_kobo });
    if (r.ok) return finish('paystack refund accepted');
    if (r.definitive) {       // Paystack clearly refused: release the claim so it can be tried again
      await db.rpc('finish_refund', { p_ref: b.ref, p_staff: staff, p_done: false, p_note: r.error });
      return json(502, { error: 'Paystack refused the refund: ' + r.error + '. You can refund it from the Paystack dashboard, then press "Mark refunded".' });
    }
    console.error('refund: unknown result', b.ref, r.error);
    return json(502, { error: 'We could not tell whether Paystack refunded it (' + r.error + '). Open Paystack and look for this transaction before trying again. If the refund is there, press "Mark refunded".' });
  }
  return json(400, { error: 'Unknown action' });
};
