-- Pay-first flow. Run after 002-veurion.sql. Safe to re-run.
alter table booking_requests
  add column if not exists quote_id uuid, add column if not exists rate_plan_id text, add column if not exists rate_adr bigint,
  add column if not exists veurion_booking_id text, add column if not exists adults int, add column if not exists children int;

-- The amount comes from Veurion's charge calculation (done server-side). The pay window opens immediately.
create or replace function create_stay_booking(
  p_room_id text, p_checkin date, p_checkout date, p_adults int, p_children int, p_amount_kobo bigint,
  p_quote uuid, p_rate_plan text, p_adr bigint, p_name text, p_email text, p_phone text, p_notes text, p_utm jsonb,
  p_hold_minutes int default 30
) returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype; r text; n int;
begin
  if not exists (select 1 from rooms where id = p_room_id and active) then return json_build_object('success', false, 'error', 'unknown_room'); end if;
  if p_checkin < ulo_today() or p_checkout <= p_checkin then return json_build_object('success', false, 'error', 'bad_dates'); end if;
  if p_amount_kobo is null or p_amount_kobo <= 0 then return json_build_object('success', false, 'error', 'bad_amount'); end if;
  n := p_checkout - p_checkin;
  select * into b from booking_requests where quote_id = p_quote and rate_plan_id = p_rate_plan
     and lower(guest_email) = lower(p_email) and status = 'approved' and pay_expires_at > now() limit 1;
  if found then
    return json_build_object('success', true, 'reused', true, 'ref', b.ref, 'token', b.status_token, 'pay_url', b.pay_url);
  end if;
  r := ulo_new_ref();
  insert into booking_requests (ref, status, room_id, checkin, checkout, nights, guests, amount_kobo, guest_name, guest_email, guest_phone,
      notes, utm, status_token, pay_attempt, pay_ref, pay_expires_at, approved_at, approved_by, quote_id, rate_plan_id, rate_adr, adults, children)
  values (r, 'approved', p_room_id, p_checkin, p_checkout, n, p_adults + p_children, p_amount_kobo, left(trim(p_name), 120), lower(trim(p_email)),
      left(trim(p_phone), 40), nullif(left(trim(coalesce(p_notes, '')), 1000), ''), coalesce(p_utm, '{}'::jsonb),
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 1, r || '-1',
      now() + make_interval(mins => greatest(15, least(p_hold_minutes, 120))), now(), 'website', p_quote, p_rate_plan, p_adr, p_adults, p_children)
  returning * into b;
  insert into booking_pay_refs (pay_ref, booking_ref) values (b.pay_ref, b.ref);
  insert into booking_events (ref, event, actor, detail) values (b.ref, 'checkout_started', 'guest', json_build_object('amount_kobo', b.amount_kobo)::jsonb);
  return json_build_object('success', true, 'reused', false, 'ref', b.ref, 'pay_ref', b.pay_ref, 'token', b.status_token, 'amount_kobo', b.amount_kobo);
end $$;

create or replace function set_veurion_booking(p_ref text, p_vid text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update booking_requests set veurion_booking_id = p_vid, updated_at = now() where ref = p_ref;
  insert into booking_events (ref, event, actor, detail) values (p_ref, 'veurion_booked', 'system', json_build_object('booking_id', p_vid)::jsonb);
  return json_build_object('success', true);
end $$;

-- Paid, but Veurion would not take the booking: a person decides (offer other dates, or refund).
create or replace function flag_stay_failure(p_ref text, p_reason text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update booking_requests set status = 'needs_review', review_reason = left(p_reason, 200), updated_at = now() where ref = p_ref and status = 'paid';
  insert into booking_events (ref, event, actor, detail) values (p_ref, 'veurion_failed', 'system', json_build_object('reason', p_reason)::jsonb);
  return json_build_object('success', true);
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('create_stay_booking', 'set_veurion_booking', 'flag_stay_failure') loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
