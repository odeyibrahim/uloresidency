-- Run after 008 in a DEV project. Everything is rolled back at the end.
begin;
do $$
#variable_conflict use_variable
declare r json; ref text; t0 date := (now() at time zone 'Africa/Lagos')::date + 10;
begin
  assert (select max_guests from rooms where id = 'comfort') = 2 and (select max_guests from rooms where id = 'studio') = 3, 'room limits not corrected';
  r := create_stay_booking('comfort', t0, t0 + 3, 2, 0, 28500000, gen_random_uuid(), '7', 95000, 'Ada Obi', 'ada@example.com', '+2348012345678', null, '{}');
  assert (r->>'success')::bool, 'create_stay_booking failed: ' || r::text; ref := r->>'ref';
  assert (mark_booked_by_hand(ref, 'desk', '480')->>'error') = 'bad_status', 'booked by hand before payment';
  r := mark_booking_paid(ref || '-1', 28500000, 'NGN', 'txn-h'); assert (r->>'success')::bool, 'pay failed: ' || r::text;
  perform flag_stay_failure(ref, 'room_gone');
  assert (select status from booking_requests where booking_requests.ref = ref) = 'needs_review';
  assert (mark_booked_by_hand(ref, 'desk', 'bad id!')->>'error') = 'bad_id';
  r := mark_booked_by_hand(ref, 'desk', '480');
  assert (r->>'success')::bool and r->>'was' = 'needs_review', 'booked_by_hand failed: ' || r::text;
  assert (select status from booking_requests where booking_requests.ref = ref) = 'paid' and (select veurion_booking_id from booking_requests where booking_requests.ref = ref) = '480';
  assert (mark_booked_by_hand(ref, 'desk', '481')->>'error') = 'already_set', 'overwrote a Veurion number';
  assert json_array_length(claim_arrival_reminders(t0)) = 1, 'reminder not found after booking by hand';
  -- a wrong-amount payment must not be turned into a confirmed booking this way
  r := create_stay_booking('comfort', t0 + 20, t0 + 21, 2, 0, 9500000, gen_random_uuid(), '7', 95000, 'Bayo K', 'bayo@example.com', '+2348099999999', null, '{}'); ref := r->>'ref';
  perform mark_booking_paid(ref || '-1', 1000, 'NGN', 'txn-short');
  assert (mark_booked_by_hand(ref, 'desk', '482')->>'error') = 'amount_mismatch';
  raise notice 'db-smoke-008 passed';
end $$;
rollback;
