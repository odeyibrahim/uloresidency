-- Run after 009. Safe to re-run.
create table if not exists calendar_nights (night date primary key, rooms jsonb not null default '[]'::jsonb, fetched_at timestamptz not null default now());
alter table calendar_nights enable row level security;
revoke all on calendar_nights from public, anon, authenticated;
grant select, insert, update, delete on calendar_nights to service_role;

-- same function as 003, but a hold may now last up to 24 hours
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
    return json_build_object('success', true, 'reused', true, 'ref', b.ref, 'token', b.status_token, 'pay_url', b.pay_url, 'expires_at', b.pay_expires_at);
  end if;
  r := ulo_new_ref();
  insert into booking_requests (ref, status, room_id, checkin, checkout, nights, guests, amount_kobo, guest_name, guest_email, guest_phone,
      notes, utm, status_token, pay_attempt, pay_ref, pay_expires_at, approved_at, approved_by, quote_id, rate_plan_id, rate_adr, adults, children)
  values (r, 'approved', p_room_id, p_checkin, p_checkout, n, p_adults + p_children, p_amount_kobo, left(trim(p_name), 120), lower(trim(p_email)),
      left(trim(p_phone), 40), nullif(left(trim(coalesce(p_notes, '')), 1000), ''), coalesce(p_utm, '{}'::jsonb),
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 1, r || '-1',
      now() + make_interval(mins => greatest(15, least(p_hold_minutes, 1440))), now(), 'website', p_quote, p_rate_plan, p_adr, p_adults, p_children)
  returning * into b;
  insert into booking_pay_refs (pay_ref, booking_ref) values (b.pay_ref, b.ref);
  insert into booking_events (ref, event, actor, detail) values (b.ref, 'checkout_started', 'guest', json_build_object('amount_kobo', b.amount_kobo)::jsonb);
  return json_build_object('success', true, 'reused', false, 'ref', b.ref, 'pay_ref', b.pay_ref, 'token', b.status_token, 'amount_kobo', b.amount_kobo);
end $$;

