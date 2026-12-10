// In-memory stand-in for Supabase. The rpc() bodies mirror schema/ulo-booking-requests.sql closely enough to
// exercise the HANDLERS. They do NOT prove the SQL: run tests/db-smoke.sql in a Supabase dev project for that.
export const state = { rows: [], pay: [], events: [], rl: [], content: [], promos: [], objects: [], nlog: [], quotes: [], seq: 0, failRpc: null, failTable: null };
const ROOMS = { comfort: [9500000, 2, 'Comfort Zone'], studio: [17000000, 3, 'Sanctuary'] };
const today = () => new Date().toISOString().slice(0, 10);
const day = (s) => Date.parse(s + 'T00:00:00Z');
export function reset() { Object.assign(state, { rows: [], pay: [], events: [], rl: [], content: [], promos: [], objects: [], nlog: [], quotes: [], seq: 0, failRpc: null, failTable: null }); }

const rpcs = {
  create_booking_request(a) {
    const r = ROOMS[a.p_room_id]; if (!r) return { success: false, error: 'unknown_room' };
    if (day(a.p_checkout) <= day(a.p_checkin)) return { success: false, error: 'bad_dates' };
    if (a.p_checkin < today()) return { success: false, error: 'past_date' };
    const n = (day(a.p_checkout) - day(a.p_checkin)) / 864e5;
    if (a.p_guests > r[1]) return { success: false, error: 'too_many_guests' };
    const dup = state.rows.find(x => x.guest_email === a.p_email.toLowerCase() && x.room_id === a.p_room_id && x.checkin === a.p_checkin && ['requested', 'approved'].includes(x.status));
    if (dup) return { success: true, duplicate: true, ref: dup.ref, token: dup.status_token, amount_kobo: dup.amount_kobo };
    const row = { ref: 'ULO-ABC' + (100 + ++state.seq).toString(36).toUpperCase().slice(-3).padStart(3, 'X'), status: 'requested', room_id: a.p_room_id, checkin: a.p_checkin, checkout: a.p_checkout, nights: n, guests: a.p_guests, amount_kobo: r[0] * n, currency: 'NGN', guest_name: a.p_name, guest_email: a.p_email.toLowerCase(), guest_phone: a.p_phone, status_token: 'a'.repeat(63) + state.seq, pay_attempt: 0, rooms: { name: r[2] } };
    state.rows.push(row);
    return { success: true, duplicate: false, ref: row.ref, token: row.status_token, amount_kobo: row.amount_kobo, room_name: r[2], nights: n };
  },
  approve_booking_request(a) {
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b) return { success: false, error: 'not_found' };
    if (b.status === 'approved' && b.pay_url && b.pay_expires_at > Date.now()) return { success: true, already_approved: true, pay_url: b.pay_url, pay_ref: b.pay_ref };
    if (!['requested', 'approved', 'expired'].includes(b.status)) return { success: false, error: 'bad_status', status: b.status };
    b.pay_attempt++; b.pay_ref = b.ref + '-' + b.pay_attempt; b.pay_url = null; b.status = 'approved'; b.pay_expires_at = Date.now() + a.p_hold_minutes * 60000;
    state.pay.push([b.pay_ref, b.ref]);
    return { success: true, already_approved: false, ref: b.ref, pay_ref: b.pay_ref, amount_kobo: b.amount_kobo, guest_email: b.guest_email, guest_name: b.guest_name, guest_phone: b.guest_phone, pay_expires_at: new Date(b.pay_expires_at).toISOString() };
  },
  set_booking_pay_url(a) { const b = state.rows.find(x => x.pay_ref === a.p_pay_ref); if (b) b.pay_url = a.p_url; return { success: !!b }; },
  decline_booking_request(a) {
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b) return { success: false };
    if (!['requested', 'approved'].includes(b.status)) return { success: false, status: b.status };
    const was = b.status; b.status = 'declined'; return { success: true, was, guest_email: b.guest_email, guest_name: b.guest_name, room_id: b.room_id, checkin: b.checkin, checkout: b.checkout };
  },
  mark_booking_paid(a) {
    const link = state.pay.find(x => x[0] === a.p_pay_ref); if (!link) return { success: false, reason: 'unknown_reference' };
    const b = state.rows.find(x => x.ref === link[1]);
    if (b.status === 'paid') return { success: true, already_processed: true, ref: b.ref };
    if (String(a.p_currency).toUpperCase() !== b.currency || a.p_amount_kobo !== b.amount_kobo) { b.status = 'needs_review'; b.paid_amount_kobo = a.p_amount_kobo; return { success: false, reason: 'amount_mismatch', ref: b.ref, paid_kobo: a.p_amount_kobo, expected_kobo: b.amount_kobo }; }
    if (b.status !== 'approved' || b.pay_expires_at < Date.now()) { b.status = 'needs_review'; return { success: false, reason: 'paid_after_hold', ref: b.ref }; }
    Object.assign(b, { status: 'paid', paid_at: new Date().toISOString(), paid_amount_kobo: a.p_amount_kobo, paystack_txn_id: a.p_txn_id }); return { success: true, already_processed: false, ref: b.ref };
  },
  get_booking_status(a) { const b = state.rows.find(x => x.ref === a.p_ref && x.status_token === a.p_token); return b ? { ref: b.ref, status: b.status } : { error: 'not_found' }; },
  cancel_paid_booking(a) {
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b) return { success: false, error: 'not_found' };
    if (b.status !== 'paid') return { success: false, error: 'bad_status', status: b.status };
    const r = Math.max(0, Math.min(a.p_refund_kobo || 0, b.paid_amount_kobo ?? b.amount_kobo));
    Object.assign(b, { status: r > 0 ? 'refund_due' : 'cancelled', refund_kobo: r, cancelled_by: a.p_staff, cancel_reason: a.p_reason });
    return { success: true, ref: b.ref, refund_kobo: r, veurion_booking_id: b.veurion_booking_id || null, guest_name: b.guest_name, guest_email: b.guest_email, guest_phone: b.guest_phone, checkin: b.checkin, checkout: b.checkout, nights: b.nights, room_id: b.room_id };
  },
  claim_refund(a) {
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b) return { success: false, error: 'not_found' };
    if (b.status !== 'refund_due') return { success: false, error: 'bad_status', status: b.status };
    if (b.refund_started_at && b.refund_started_at > Date.now() - 600000) return { success: false, error: 'in_progress' };
    const amt = a.p_amount_kobo ?? b.refund_kobo ?? b.paid_amount_kobo ?? b.amount_kobo;
    if (amt <= 0 || amt > (b.paid_amount_kobo ?? b.amount_kobo)) return { success: false, error: 'bad_amount' };
    b.refund_kobo = amt; b.refund_started_at = Date.now();
    return { success: true, ref: b.ref, txn: b.paystack_txn_id, pay_ref: b.pay_ref, amount_kobo: amt, guest_name: b.guest_name, guest_email: b.guest_email, guest_phone: b.guest_phone, checkin: b.checkin, checkout: b.checkout, nights: b.nights, room_id: b.room_id };
  },
  finish_refund(a) {
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b || b.status !== 'refund_due') return { success: false, error: 'bad_status' };
    if (a.p_done) { b.status = 'refunded'; } else b.refund_started_at = null;
    return { success: true, ref: b.ref, refund_kobo: b.refund_kobo };
  },
  claim_arrival_reminders(a) {
    const out = state.rows.filter(b => b.status === 'paid' && b.checkin === a.p_date && !b.reminder_sent_at && (!b.quote_id || b.veurion_booking_id));
    out.forEach(b => { b.reminder_sent_at = Date.now(); });
    return out.map(b => ({ ref: b.ref, checkin: b.checkin, checkout: b.checkout, nights: b.nights, guest_name: b.guest_name, guest_email: b.guest_email, guest_phone: b.guest_phone, room: ROOMS[b.room_id]?.[2] }));
  },
  daily_digest(a) {
    const nm = b => b.guest_name + ' (' + ROOMS[b.room_id]?.[2] + ')';
    return { arrivals: state.rows.filter(b => b.status === 'paid' && b.checkin === a.p_date).map(nm), departures: state.rows.filter(b => b.status === 'paid' && b.checkout === a.p_date).map(nm),
      needs_review: state.rows.filter(b => b.status === 'needs_review').length, refunds_due: state.rows.filter(b => b.status === 'refund_due').length, requests: state.rows.filter(b => b.status === 'requested').length };
  },
  create_stay_booking(a) {
    const r = ROOMS[a.p_room_id]; if (!r) return { success: false, error: 'unknown_room' };
    if (day(a.p_checkout) <= day(a.p_checkin) || a.p_checkin < today()) return { success: false, error: 'bad_dates' };
    if (!(a.p_amount_kobo > 0)) return { success: false, error: 'bad_amount' };
    const email = String(a.p_email || '').toLowerCase();
    const old = state.rows.find(x => x.quote_id === a.p_quote && x.rate_plan_id === a.p_rate_plan && x.guest_email === email && x.status === 'approved' && x.pay_expires_at > Date.now());
    if (old) return { success: true, reused: true, ref: old.ref, token: old.status_token, pay_url: old.pay_url };
    const ref = 'ULO-W' + String(100 + ++state.seq).padStart(5, 'X'), n = (day(a.p_checkout) - day(a.p_checkin)) / 864e5;
    const row = { ref, status: 'approved', room_id: a.p_room_id, checkin: a.p_checkin, checkout: a.p_checkout, nights: n, guests: a.p_adults + a.p_children, adults: a.p_adults, children: a.p_children,
      amount_kobo: a.p_amount_kobo, currency: 'NGN', guest_name: a.p_name, guest_email: email, guest_phone: a.p_phone, notes: a.p_notes || null, status_token: 'c'.repeat(63) + state.seq,
      pay_attempt: 1, pay_ref: ref + '-1', pay_expires_at: Date.now() + 30 * 60000, quote_id: a.p_quote, rate_plan_id: a.p_rate_plan, rate_adr: a.p_adr, veurion_booking_id: null, fulfil_started_at: null, rooms: { name: r[2] } };
    state.rows.push(row); state.pay.push([row.pay_ref, ref]);
    return { success: true, reused: false, ref, pay_ref: row.pay_ref, token: row.status_token, amount_kobo: row.amount_kobo };
  },
  claim_fulfilment(a) { const b = state.rows.find(x => x.ref === a.p_ref); if (!b || b.status !== 'paid' || b.veurion_booking_id || b.fulfil_started_at) return false; b.fulfil_started_at = new Date().toISOString(); return true; },
  set_veurion_booking(a) { const b = state.rows.find(x => x.ref === a.p_ref); if (b) b.veurion_booking_id = a.p_vid; return { success: !!b }; },
  flag_stay_failure(a) { const b = state.rows.find(x => x.ref === a.p_ref); if (!b || b.status !== 'paid') return { success: false }; b.status = 'needs_review'; b.review_reason = String(a.p_reason || '').slice(0, 200); return { success: true }; },
  mark_booked_by_hand(a) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(a.p_vid || '')) return { success: false, error: 'bad_id' };
    const b = state.rows.find(x => x.ref === a.p_ref); if (!b) return { success: false, error: 'not_found' };
    if (!b.quote_id) return { success: false, error: 'not_web_booking' };
    if (!['paid', 'needs_review'].includes(b.status)) return { success: false, error: 'bad_status', status: b.status };
    if (b.veurion_booking_id) return { success: false, error: 'already_set' };
    if (b.status === 'needs_review' && b.paid_amount_kobo !== b.amount_kobo) return { success: false, error: 'amount_mismatch' };
    const was = b.status; Object.assign(b, { status: 'paid', veurion_booking_id: a.p_vid, review_reason: null, fulfil_started_at: b.fulfil_started_at || new Date().toISOString() });
    return { success: true, ref: b.ref, was, veurion_booking_id: a.p_vid };
  },
  expire_stale_bookings() { return []; },
  resolve_booking_review(a) { const b = state.rows.find(x => x.ref === a.p_ref); if (b?.status !== 'needs_review') return { success: false }; b.status = a.p_outcome === 'honour' ? 'paid' : 'refund_due'; return { success: true }; }
};

function table(name) {
  const f = []; let lim = 1e9, head = false, one = false, maybe = false, ins = null, del = false, ups = null, upd = null;
  const src = () => name === 'notification_log' ? state.nlog : name === 'rate_limits' ? state.rl : name === 'stay_quotes' ? state.quotes : name === 'site_content' ? state.content : name === 'site_promos' ? state.promos : state.rows;
  const run = () => {
    if (state.failTable === name) return { data: null, error: { message: 'db down' } };
    if (ins && name === 'stay_quotes') { const row = { id: globalThis.crypto.randomUUID(), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * 60000).toISOString(), ...ins }; state.quotes.push(row); return { data: { id: row.id }, error: null }; }
    if (ins) { const a = name === 'notification_log' ? state.nlog : state.rl; a.push({ id: a.length + 1, ...ins, created_at: new Date().toISOString() }); return { data: null, error: null }; }
    if (upd) { src().filter(r => f.every(fn => fn(r))).forEach(r => Object.assign(r, upd)); return { data: null, error: null }; }
    if (ups) { const a = src(), k = ups.key ?? ups.slug, ix = a.findIndex(r => (r.key ?? r.slug) === k); if (ix >= 0) a[ix] = ups; else a.push(ups); return { data: null, error: null }; }
    if (del) { const a = src(); for (let n = a.length - 1; n >= 0; n--) if (f.every(fn => fn(a[n]))) a.splice(n, 1); return { data: null, error: null }; }
    const rows = src().filter(r => f.every(fn => fn(r))).slice(0, lim);
    if (head) return { count: rows.length, error: null };
    if (maybe) return { data: rows[0] || null, error: null };
    if (one) return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'no rows' } };
    return { data: rows, error: null };
  };
  const q = {
    select(_c, o) { head = !!o?.head; return q; }, eq(k, v) { f.push(r => r[k] === v); return q; }, gte(k, v) { f.push(r => r[k] >= v); return q; }, lt(k, v) { f.push(r => r[k] < v); return q; }, or() { return q; },
    order() { return q; }, limit(n) { lim = n; return q; }, single() { one = true; return q; }, maybeSingle() { maybe = true; return q; },
    insert(v) { ins = v; return q; }, update(v) { upd = v; return q; }, not(k, op, v) { f.push(r => (op === 'is' && v === null ? r[k] != null : true)); return q; }, is(k, v) { f.push(r => (v === null ? r[k] == null : r[k] === v)); return q; }, in(k, vals) { f.push(r => vals.includes(r[k])); return q; }, upsert(v) { ups = v; return q; }, delete() { del = true; return q; },
    then(res, rej) { return Promise.resolve(run()).then(res, rej); }
  };
  return q;
}
export function createClient() {
  return {
    from: table,
    storage: { from: () => ({ upload: async (key, buf) => { state.objects.push([key, buf.length]); return { error: null }; }, getPublicUrl: k => ({ data: { publicUrl: 'https://x.supabase.co/storage/v1/object/public/site-images/' + k } }) }) },
    rpc: async (name, args) => state.failRpc === name ? { data: null, error: { message: 'db down' } } : { data: rpcs[name](args), error: null }
  };
}
