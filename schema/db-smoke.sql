-- Run in the Supabase SQL editor of a DEV project (or a branch). Everything is rolled back at the end.
-- Any failed check raises an exception and names what broke.
begin;
do $$
#variable_conflict use_variable
declare r json; ref text; payref text; tok text; st text; t0 date := (now() at time zone 'Africa/Lagos')::date + 10;
begin
  -- price is decided by the server
  r := create_booking_request('comfort', t0, t0 + 3, 2, 'Ada Obi', 'ada@example.com', '+2348012345678', null, '{}');
  assert (r->>'success')::bool, 'create failed: ' || r::text;
  assert (r->>'amount_kobo')::bigint = 3 * 9500000, 'wrong server price';
  ref := r->>'ref'; tok := r->>'token';
  assert length(tok) = 64, 'token should be 64 hex chars';

  -- duplicate returns the same request
  r := create_booking_request('comfort', t0, t0 + 3, 2, 'Ada Obi', 'ADA@example.com', '+2348012345678', null, '{}');
  assert (r->>'duplicate')::bool and r->>'ref' = ref, 'duplicate guard failed';

  -- rejects bad input
  assert (create_booking_request('comfort', t0, t0, 2, 'A', 'a@b.co', '1', null, '{}')->>'error') = 'bad_dates';
  assert (create_booking_request('comfort', t0, t0 + 1, 9, 'A', 'a@b.co', '1', null, '{}')->>'error') = 'too_many_guests';
  assert (create_booking_request('nope', t0, t0 + 1, 1, 'A', 'a@b.co', '1', null, '{}')->>'error') = 'unknown_room';
  assert (create_booking_request('comfort', t0 - 40, t0 - 38, 1, 'A', 'a@b.co', '1', null, '{}')->>'error') = 'past_date';

  -- cannot pay before approval
  r := mark_booking_paid(ref || '-1', 28500000, 'NGN', 't0');
  assert r->>'reason' = 'unknown_reference', 'unissued reference must be unknown';

  -- approve, then pay the wrong amount -> flagged, not paid
  r := approve_booking_request(ref, 'desk', 120);
  assert (r->>'success')::bool, 'approve failed'; payref := r->>'pay_ref';
  assert payref = ref || '-1';
  r := mark_booking_paid(payref, 9500000, 'NGN', 'txn-short');
  assert r->>'reason' = 'amount_mismatch', 'short payment must be flagged';
  select status into st from booking_requests where booking_requests.ref = ref;
  assert st = 'needs_review', 'status should be needs_review, was ' || st;
  r := resolve_booking_review(ref, 'desk', 'refund');
  select status into st from booking_requests where booking_requests.ref = ref;
  assert st = 'refund_due', 'refund outcome failed';

  -- a second booking: correct amount pays once, and is idempotent
  r := create_booking_request('studio', t0 + 20, t0 + 22, 2, 'Bayo K', 'bayo@example.com', '+2348099999999', 'late arrival', '{}');
  ref := r->>'ref';
  r := approve_booking_request(ref, 'desk', 120); payref := r->>'pay_ref';
  assert (select set_booking_pay_url(payref, 'https://checkout.paystack.com/x')->>'success')::bool;
  r := approve_booking_request(ref, 'desk', 120);
  assert (r->>'already_approved')::bool and r->>'pay_ref' = payref, 'approve should be idempotent while link is live';
  r := mark_booking_paid(payref, 34000000, 'ngn', 'txn-ok');
  assert (r->>'success')::bool and not (r->>'already_processed')::bool, 'exact payment should succeed: ' || r::text;
  r := mark_booking_paid(payref, 34000000, 'NGN', 'txn-ok');
  assert (r->>'already_processed')::bool, 'second webhook must be a no-op';
  assert (select count(*) from booking_events where booking_events.ref = ref and event = 'paid') = 1, 'paid event logged twice';

  -- hold lapses -> expire -> late payment on the OLD reference is flagged, not lost
  r := create_booking_request('super', t0 + 30, t0 + 31, 1, 'Chi M', 'chi@example.com', '+2348077777777', null, '{}');
  ref := r->>'ref';
  r := approve_booking_request(ref, 'desk', 15); payref := r->>'pay_ref';
  update booking_requests set pay_expires_at = now() - interval '1 minute' where booking_requests.ref = ref;
  r := expire_stale_bookings();
  assert r::text like '%' || ref || '%', 'expiry should report the lapsed booking';
  r := approve_booking_request(ref, 'desk', 60);                -- staff re-approve after expiry
  assert r->>'pay_ref' = ref || '-2', 're-approval must issue a fresh Paystack reference';
  r := mark_booking_paid(ref || '-1', 15000000, 'NGN', 'txn-old-link');  -- guest pays on the older link
  assert (r->>'success')::bool, 'older link with exact amount while approved is honoured';

  -- status page needs the token
  assert (get_booking_status(ref, 'wrong')->>'error') = 'not_found', 'status leaked without token';

  -- lock-down: anon/authenticated must not be able to run anything
  if exists (select 1 from pg_roles where rolname = 'anon') then
    assert not has_function_privilege('anon', 'mark_booking_paid(text,bigint,text,text)', 'execute'), 'anon can run mark_booking_paid';
    assert not has_function_privilege('anon', 'approve_booking_request(text,text,int)', 'execute'), 'anon can run approve';
    assert not has_table_privilege('anon', 'booking_requests', 'select'), 'anon can read booking_requests';
  end if;
  assert (select relrowsecurity from pg_class where relname = 'booking_requests'), 'RLS off on booking_requests';
  raise notice 'ALL DB SMOKE CHECKS PASSED';
end $$;
rollback;
