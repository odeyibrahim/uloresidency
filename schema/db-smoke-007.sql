-- Run after 007 in a DEV project. Everything is rolled back at the end.
begin;
do $$
#variable_conflict use_variable
declare r json; ref text; t0 date := (now() at time zone 'Africa/Lagos')::date + 10; n int;
begin
  r := create_booking_request('comfort', t0, t0 + 3, 2, 'Ada Obi', 'ada@example.com', '+2348012345678', null, '{}');
  ref := r->>'ref';
  -- only paid bookings can be cancelled
  assert (cancel_paid_booking(ref, 'desk', 'test', 100)->>'error') = 'bad_status', 'cancelled an unpaid booking';
  r := approve_booking_request(ref, 'desk', 120);
  r := mark_booking_paid(ref || '-1', 28500000, 'NGN', 'txn1');
  assert (r->>'success')::bool, 'pay failed: ' || r::text;

  -- reminders: wrong day finds nothing; right day finds it once
  assert json_array_length(claim_arrival_reminders(t0 + 1)) = 0, 'reminded the wrong day';
  assert json_array_length(claim_arrival_reminders(t0)) = 1, 'reminder not found';
  assert json_array_length(claim_arrival_reminders(t0)) = 0, 'reminded twice';
  r := daily_digest(t0);
  assert json_array_length(r->'arrivals') = 1 and (r->>'refunds_due')::int = 0, 'digest wrong: ' || r::text;

  -- cancel with a partial refund (capped at what was paid)
  r := cancel_paid_booking(ref, 'desk', 'guest asked', 999999999);
  assert (r->>'success')::bool and (r->>'refund_kobo')::bigint = 28500000, 'refund not capped: ' || r::text;
  assert (select status from booking_requests where booking_requests.ref = ref) = 'refund_due';
  assert (cancel_paid_booking(ref, 'desk', 'again', 1)->>'error') = 'bad_status', 'cancelled twice';
  assert (daily_digest(t0)->>'refunds_due')::int = 1;

  -- refund: claim once, a second claim is blocked, a failure releases it, success closes it
  assert (claim_refund(ref, 'desk', 99999999999)->>'error') = 'bad_amount', 'over-refund allowed';
  r := claim_refund(ref, 'desk', null);
  assert (r->>'success')::bool and r->>'txn' = 'txn1' and (r->>'amount_kobo')::bigint = 28500000, 'claim failed: ' || r::text;
  assert (claim_refund(ref, 'desk', null)->>'error') = 'in_progress', 'double refund possible';
  perform finish_refund(ref, 'desk', false, 'paystack said no');
  assert (claim_refund(ref, 'desk', 1000000)->>'success')::bool, 'claim not released after failure';
  perform finish_refund(ref, 'desk', true, 'ok');
  assert (select status from booking_requests where booking_requests.ref = ref) = 'refunded';
  assert (claim_refund(ref, 'desk', null)->>'error') = 'bad_status', 'refunded twice';
  assert (get_booking_status(ref, (select status_token from booking_requests where booking_requests.ref = ref))->>'status') = 'refunded';

  -- notification log accepts the app's rows
  insert into notification_log (event, ref, to_number, template, params, status) values ('paid', ref, '234800', 'ulo_paid_alert', '["a"]', 'failed');
  select count(*) into n from notification_log; assert n = 1;
  raise notice 'db-smoke-007 passed';
end $$;
rollback;
