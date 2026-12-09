-- Ulõ Residency: request-to-book schema (Supabase / Postgres 15+). Safe to re-run.
--
-- Flow:  requested -> approved (staff blocked the nights in Veurion; exact-amount pay link issued)
--        approved  -> paid     (Paystack webhook; amount verified INSIDE the database)
--        requested|approved -> declined | expired
--        paid-but-wrong-amount, or paid after the hold lapsed -> needs_review (staff decide)
--        needs_review -> paid | refund_due
--
-- Veurion stays the inventory source of truth. Nothing here sells a night by itself.
-- Everything is reached ONLY by Netlify functions using the service-role key:
-- RLS is on with no policies, and all functions are revoked from anon/authenticated
-- (the anon key is public, and Supabase exposes public functions over RPC).

-- ---------- tables ----------
create table if not exists rate_limits (
  id bigserial primary key,
  bucket_key text not null,
  created_at timestamptz not null default now()
);
create index if not exists rate_limits_bucket_idx on rate_limits (bucket_key, created_at);

-- Server-side price list: the browser's price is never trusted.
create table if not exists rooms (
  id         text primary key,
  name       text not null,
  price_kobo bigint not null check (price_kobo > 0),
  max_guests int  not null check (max_guests > 0),
  active     boolean not null default true
);
insert into rooms (id, name, price_kobo, max_guests) values
  ('comfort',  'Comfort Zone',           9500000, 2),
  ('super',    'Super Comfort Zone',    15000000, 2),
  ('studio',   'Sanctuary',             17000000, 3),
  ('oneroom',  'One Bedroom Apartment', 23000000, 3),
  ('poolview', 'One Bedroom Pool View', 24500000, 3),
  ('twobed',   'Two Bedroom Apartment', 30000000, 6)
on conflict (id) do nothing;   -- edit prices here (kobo = naira x 100), never in the browser

create table if not exists booking_requests (
  id              uuid primary key default gen_random_uuid(),
  ref             text not null unique,
  status          text not null default 'requested'
                  check (status in ('requested','approved','paid','declined','expired','needs_review','refund_due')),
  room_id         text not null references rooms(id),
  checkin         date not null,
  checkout        date not null,
  nights          int  not null check (nights between 1 and 30),
  guests          int  not null check (guests between 1 and 8),
  amount_kobo     bigint not null check (amount_kobo > 0),     -- quoted by the SERVER
  currency        text not null default 'NGN',
  guest_name      text not null,
  guest_email     text not null,
  guest_phone     text not null,
  notes           text,
  utm             jsonb not null default '{}'::jsonb,
  status_token    text not null,                                -- lets the guest see their own status page
  pay_attempt     int  not null default 0,
  pay_ref         text unique,                                   -- Paystack reference, new for every approval
  pay_url         text,
  pay_expires_at  timestamptz,
  approved_at     timestamptz,
  approved_by     text,
  paid_at         timestamptz,
  paid_amount_kobo bigint,
  paystack_txn_id text,
  review_reason   text,
  decline_reason  text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (checkout > checkin)
);
create index if not exists booking_requests_status_idx on booking_requests (status, created_at desc);
create index if not exists booking_requests_email_idx  on booking_requests (lower(guest_email), checkin);

create table if not exists booking_events (
  id bigserial primary key,
  ref text not null,
  event text not null,
  actor text,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists booking_events_ref_idx on booking_events (ref, at);

-- every Paystack reference ever issued for a booking, so a payment on an older link still finds its booking
create table if not exists booking_pay_refs (
  pay_ref     text primary key,
  booking_ref text not null references booking_requests(ref),
  created_at  timestamptz not null default now()
);

alter table rate_limits      enable row level security;
alter table booking_pay_refs enable row level security;
alter table rooms            enable row level security;
alter table booking_requests enable row level security;
alter table booking_events   enable row level security;
revoke all on rate_limits, rooms, booking_requests, booking_events, booking_pay_refs from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on rate_limits, rooms, booking_requests, booking_events, booking_pay_refs from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on rate_limits, rooms, booking_requests, booking_events, booking_pay_refs from authenticated'; end if;
end $$;

-- ---------- helpers ----------
create or replace function ulo_today() returns date
language sql stable as $$ select (now() at time zone 'Africa/Lagos')::date $$;

create or replace function ulo_new_ref() returns text
language plpgsql volatile as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  -- no 0/O/1/I/L
  r text; i int;
begin
  loop
    r := 'ULO-';
    for i in 1..6 loop
      r := r || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from booking_requests where ref = r);
  end loop;
  return r;
end $$;

-- ---------- create ----------
create or replace function create_booking_request(
  p_room_id text, p_checkin date, p_checkout date, p_guests int,
  p_name text, p_email text, p_phone text, p_notes text, p_utm jsonb
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  rm rooms%rowtype; n int; existing booking_requests%rowtype; open_count int; new_row booking_requests%rowtype;
begin
  select * into rm from rooms where id = p_room_id and active;
  if not found then return json_build_object('success', false, 'error', 'unknown_room'); end if;
  if p_checkin is null or p_checkout is null or p_checkout <= p_checkin then
    return json_build_object('success', false, 'error', 'bad_dates'); end if;
  if p_checkin < ulo_today() then return json_build_object('success', false, 'error', 'past_date'); end if;
  if p_checkin > ulo_today() + 548 then return json_build_object('success', false, 'error', 'too_far'); end if;
  n := p_checkout - p_checkin;
  if n < 1 or n > 30 then return json_build_object('success', false, 'error', 'bad_nights'); end if;
  if p_guests is null or p_guests < 1 or p_guests > rm.max_guests then
    return json_build_object('success', false, 'error', 'too_many_guests'); end if;

  -- same guest, same room and dates, still open: return it instead of creating a duplicate
  select * into existing from booking_requests
   where lower(guest_email) = lower(p_email) and room_id = p_room_id
     and checkin = p_checkin and checkout = p_checkout and status in ('requested','approved')
   order by created_at desc limit 1;
  if found then
    return json_build_object('success', true, 'duplicate', true, 'ref', existing.ref,
      'token', existing.status_token, 'amount_kobo', existing.amount_kobo);
  end if;

  select count(*) into open_count from booking_requests
   where lower(guest_email) = lower(p_email) and status = 'requested';
  if open_count >= 3 then return json_build_object('success', false, 'error', 'too_many_open'); end if;

  insert into booking_requests (ref, room_id, checkin, checkout, nights, guests, amount_kobo,
                                guest_name, guest_email, guest_phone, notes, utm, status_token)
  values (ulo_new_ref(), rm.id, p_checkin, p_checkout, n, p_guests, rm.price_kobo * n,
          left(trim(p_name), 120), lower(trim(p_email)), left(trim(p_phone), 40),
          nullif(left(trim(coalesce(p_notes, '')), 1000), ''), coalesce(p_utm, '{}'::jsonb),
          replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
  returning * into new_row;
  insert into booking_events (ref, event, actor, detail)
  values (new_row.ref, 'requested', 'guest', json_build_object('amount_kobo', new_row.amount_kobo)::jsonb);

  return json_build_object('success', true, 'duplicate', false, 'ref', new_row.ref,
    'token', new_row.status_token, 'amount_kobo', new_row.amount_kobo, 'room_name', rm.name, 'nights', n);
end $$;

-- ---------- approve (staff blocked the nights in Veurion) ----------
create or replace function approve_booking_request(p_ref text, p_staff text, p_hold_minutes int default 120)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype;
begin
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status = 'approved' and b.pay_url is not null and b.pay_expires_at > now() then
    return json_build_object('success', true, 'already_approved', true, 'ref', b.ref, 'pay_ref', b.pay_ref,
      'pay_url', b.pay_url, 'pay_expires_at', b.pay_expires_at);
  end if;
  if b.status not in ('requested','approved','expired') then
    return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  if b.checkin < ulo_today() then return json_build_object('success', false, 'error', 'past_date'); end if;

  -- a Paystack reference can only be initialised once, so every approval gets a fresh one
  update booking_requests set status = 'approved', pay_attempt = pay_attempt + 1,
         pay_ref = b.ref || '-' || (b.pay_attempt + 1), pay_url = null,
         pay_expires_at = now() + make_interval(mins => greatest(15, least(p_hold_minutes, 1440))),
         approved_at = now(), approved_by = left(p_staff, 80), updated_at = now()
   where id = b.id returning * into b;
  insert into booking_pay_refs (pay_ref, booking_ref) values (b.pay_ref, b.ref);
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'approved', p_staff, json_build_object('pay_ref', b.pay_ref, 'expires', b.pay_expires_at)::jsonb);

  return json_build_object('success', true, 'already_approved', false, 'ref', b.ref, 'pay_ref', b.pay_ref,
    'amount_kobo', b.amount_kobo, 'guest_email', b.guest_email, 'guest_name', b.guest_name,
    'guest_phone', b.guest_phone, 'pay_expires_at', b.pay_expires_at);
end $$;

create or replace function set_booking_pay_url(p_pay_ref text, p_url text)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype;
begin
  update booking_requests set pay_url = p_url, updated_at = now()
   where pay_ref = p_pay_ref and status = 'approved' returning * into b;
  if not found then return json_build_object('success', false); end if;
  return json_build_object('success', true, 'ref', b.ref);
end $$;

-- ---------- decline ----------
create or replace function decline_booking_request(p_ref text, p_staff text, p_reason text)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype; was text;
begin
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status = 'declined' then return json_build_object('success', true, 'already_declined', true); end if;
  if b.status not in ('requested','approved') then
    return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  was := b.status;
  update booking_requests set status = 'declined', decline_reason = left(p_reason, 300), updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'declined', p_staff, json_build_object('reason', p_reason, 'was', was)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'was', was, 'guest_email', b.guest_email,
    'guest_name', b.guest_name, 'room_id', b.room_id, 'checkin', b.checkin, 'checkout', b.checkout);
end $$;

-- ---------- paid (Paystack webhook). Idempotent, and checks the amount. ----------
create or replace function mark_booking_paid(p_pay_ref text, p_amount_kobo bigint, p_currency text, p_txn_id text)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype;
begin
  select r.* into b from booking_requests r join booking_pay_refs x on x.booking_ref = r.ref
   where x.pay_ref = p_pay_ref for update of r;
  if not found then return json_build_object('success', false, 'reason', 'unknown_reference'); end if;
  if b.status = 'paid' then
    return json_build_object('success', true, 'already_processed', true, 'ref', b.ref); end if;
  if b.status in ('needs_review','refund_due') and b.paystack_txn_id = p_txn_id then
    return json_build_object('success', false, 'reason', 'already_flagged', 'ref', b.ref); end if;

  if upper(coalesce(p_currency, '')) <> b.currency or p_amount_kobo is distinct from b.amount_kobo then
    update booking_requests set status = 'needs_review', paid_amount_kobo = p_amount_kobo, paystack_txn_id = p_txn_id,
           review_reason = 'amount_mismatch: paid ' || coalesce(p_amount_kobo::text, '?') || ' ' || coalesce(p_currency, '?')
                           || ', expected ' || b.amount_kobo || ' ' || b.currency, updated_at = now() where id = b.id;
    insert into booking_events (ref, event, actor, detail)
    values (b.ref, 'amount_mismatch', 'paystack', json_build_object('paid', p_amount_kobo, 'expected', b.amount_kobo, 'currency', p_currency)::jsonb);
    return json_build_object('success', false, 'reason', 'amount_mismatch', 'ref', b.ref,
      'paid_kobo', p_amount_kobo, 'expected_kobo', b.amount_kobo);
  end if;

  if b.status <> 'approved' or b.pay_expires_at < now() then
    -- money arrived but the hold lapsed (or the request was declined): the nights may already be released
    update booking_requests set status = 'needs_review', paid_amount_kobo = p_amount_kobo, paystack_txn_id = p_txn_id,
           review_reason = 'paid_after_hold: status was ' || b.status, updated_at = now() where id = b.id;
    insert into booking_events (ref, event, actor, detail)
    values (b.ref, 'paid_after_hold', 'paystack', json_build_object('was', b.status)::jsonb);
    return json_build_object('success', false, 'reason', 'paid_after_hold', 'ref', b.ref, 'was', b.status);
  end if;

  update booking_requests set status = 'paid', paid_at = now(), paid_amount_kobo = p_amount_kobo,
         paystack_txn_id = p_txn_id, updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'paid', 'paystack', json_build_object('txn', p_txn_id, 'amount', p_amount_kobo)::jsonb);
  return json_build_object('success', true, 'already_processed', false, 'ref', b.ref);
end $$;

-- ---------- staff resolves a flagged payment ----------
create or replace function resolve_booking_review(p_ref text, p_staff text, p_outcome text)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype;
begin
  if p_outcome not in ('honour','refund') then return json_build_object('success', false, 'error', 'bad_outcome'); end if;
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status <> 'needs_review' then return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  update booking_requests set status = case when p_outcome = 'honour' then 'paid' else 'refund_due' end,
         paid_at = case when p_outcome = 'honour' then now() else paid_at end, updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'review_' || p_outcome, p_staff, json_build_object('reason', b.review_reason)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'outcome', p_outcome);
end $$;

-- ---------- expiry (run every 15 min). Returns what lapsed so staff can release the Veurion blocks. ----------
create or replace function expire_stale_bookings(p_request_hours int default 24)
returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare out json;
begin
  with gone as (
    update booking_requests set status = 'expired', updated_at = now()
     where (status = 'approved'  and pay_expires_at < now())
        or (status = 'requested' and created_at < now() - make_interval(hours => p_request_hours))
        or (status in ('requested','approved') and checkin < ulo_today())
    returning ref, room_id, checkin, checkout, guest_name, approved_at is not null as was_approved
  ), ev as (
    insert into booking_events (ref, event, actor, detail)
    select ref, 'expired', 'system', json_build_object('was_approved', was_approved)::jsonb from gone
  )
  select coalesce(json_agg(gone), '[]'::json) into out from gone;
  return out;
end $$;

-- ---------- guest-facing status (needs the private token) ----------
create or replace function get_booking_status(p_ref text, p_token text)
returns json
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select json_build_object('ref', b.ref, 'status', b.status, 'room', r.name, 'checkin', b.checkin,
           'checkout', b.checkout, 'nights', b.nights, 'amount_kobo', b.amount_kobo,
           'pay_url', case when b.status = 'approved' and b.pay_expires_at > now() then b.pay_url end,
           'pay_expires_at', case when b.status = 'approved' then b.pay_expires_at end)
         from booking_requests b join rooms r on r.id = b.room_id
         where b.ref = p_ref and b.status_token = p_token), json_build_object('error', 'not_found'))
$$;

-- ---------- lock everything down ----------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('create_booking_request','approve_booking_request',
              'set_booking_pay_url','decline_booking_request','mark_booking_paid','resolve_booking_review',
              'expire_stale_bookings','get_booking_status','ulo_new_ref','ulo_today')
  loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
