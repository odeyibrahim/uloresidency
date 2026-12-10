-- Run after 006. Safe to re-run.
-- Adds: cancellation and refund tracking, arrival reminders, the daily digest, and the WhatsApp message log.

alter table booking_requests add column if not exists cancelled_at       timestamptz;
alter table booking_requests add column if not exists cancelled_by       text;
alter table booking_requests add column if not exists cancel_reason      text;
alter table booking_requests add column if not exists refund_kobo        bigint;
alter table booking_requests add column if not exists refund_started_at  timestamptz;
alter table booking_requests add column if not exists refunded_at        timestamptz;
alter table booking_requests add column if not exists reminder_sent_at   timestamptz;

alter table booking_requests drop constraint if exists booking_requests_status_check;
alter table booking_requests add constraint booking_requests_status_check
  check (status in ('requested','approved','paid','declined','expired','needs_review','refund_due','cancelled','refunded'));

create table if not exists notification_log (
  id          bigserial primary key,
  event       text not null,
  ref         text,
  channel     text not null default 'whatsapp',
  to_number   text not null,
  template    text not null,
  params      jsonb not null default '[]'::jsonb,
  status      text not null check (status in ('sent','skipped','failed','dead')),
  attempts    int not null default 1,
  error       text,
  wa_id       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table notification_log add column if not exists channel text not null default 'whatsapp';
create index if not exists notification_log_status_idx on notification_log (status, created_at desc);
alter table notification_log enable row level security;
revoke all on notification_log from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on notification_log from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on notification_log from authenticated'; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute 'grant all on notification_log to service_role'; execute 'grant usage, select on sequence notification_log_id_seq to service_role'; end if;
end $$;

-- ---------- staff cancels a PAID booking. refund 0 -> 'cancelled', refund > 0 -> 'refund_due' ----------
create or replace function cancel_paid_booking(p_ref text, p_staff text, p_reason text, p_refund_kobo bigint)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype; r bigint;
begin
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status <> 'paid' then return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  r := greatest(0, least(coalesce(p_refund_kobo, 0), coalesce(b.paid_amount_kobo, b.amount_kobo)));
  update booking_requests set status = case when r > 0 then 'refund_due' else 'cancelled' end,
         cancelled_at = now(), cancelled_by = p_staff, cancel_reason = left(p_reason, 300), refund_kobo = r, updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'cancelled', p_staff, json_build_object('refund_kobo', r, 'reason', p_reason)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'refund_kobo', r, 'veurion_booking_id', b.veurion_booking_id,
    'guest_name', b.guest_name, 'guest_email', b.guest_email, 'guest_phone', b.guest_phone, 'checkin', b.checkin, 'checkout', b.checkout, 'nights', b.nights, 'room_id', b.room_id);
end $$;

-- ---------- refund execution. claim -> call Paystack -> finish ----------
-- claim moves refund_due to "processing" (refund_started_at set) so two clicks cannot refund twice.
create or replace function claim_refund(p_ref text, p_staff text, p_amount_kobo bigint)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype; due bigint; amt bigint;
begin
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status <> 'refund_due' then return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  if b.refund_started_at is not null and b.refund_started_at > now() - interval '10 minutes' then
    return json_build_object('success', false, 'error', 'in_progress'); end if;
  due := coalesce(b.refund_kobo, b.paid_amount_kobo, b.amount_kobo);
  amt := coalesce(p_amount_kobo, due);
  if amt <= 0 or amt > coalesce(b.paid_amount_kobo, b.amount_kobo) then return json_build_object('success', false, 'error', 'bad_amount'); end if;
  update booking_requests set refund_kobo = amt, refund_started_at = now(), updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail) values (b.ref, 'refund_started', p_staff, json_build_object('amount_kobo', amt)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'txn', b.paystack_txn_id, 'pay_ref', b.pay_ref, 'amount_kobo', amt,
    'guest_name', b.guest_name, 'guest_email', b.guest_email, 'guest_phone', b.guest_phone, 'checkin', b.checkin, 'checkout', b.checkout, 'nights', b.nights, 'room_id', b.room_id);
end $$;

-- p_done true: refunded (or staff refunded by hand). false: Paystack clearly said no, so release the claim for a retry.
create or replace function finish_refund(p_ref text, p_staff text, p_done boolean, p_note text)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype;
begin
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.status <> 'refund_due' then return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  if p_done then
    update booking_requests set status = 'refunded', refunded_at = now(), updated_at = now() where id = b.id;
  else
    update booking_requests set refund_started_at = null, updated_at = now() where id = b.id;
  end if;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, case when p_done then 'refunded' else 'refund_failed' end, p_staff, json_build_object('note', left(p_note, 200), 'amount_kobo', b.refund_kobo)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'refund_kobo', b.refund_kobo);
end $$;

-- ---------- arrival reminders: claims every paid booking arriving on p_date that has not been reminded ----------
create or replace function claim_arrival_reminders(p_date date)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare out json;
begin
  with c as (
    update booking_requests set reminder_sent_at = now()
     where status = 'paid' and checkin = p_date and reminder_sent_at is null
       and (quote_id is null or veurion_booking_id is not null)
    returning ref, checkin, checkout, nights, guest_name, guest_email, guest_phone, room_id
  )
  select coalesce(json_agg(json_build_object('ref', c.ref, 'checkin', c.checkin, 'checkout', c.checkout, 'nights', c.nights,
    'guest_name', c.guest_name, 'guest_email', c.guest_email, 'guest_phone', c.guest_phone, 'room', r.name)), '[]'::json)
    into out from c join rooms r on r.id = c.room_id;
  return out;
end $$;

-- ---------- morning summary for the owner and front desk ----------
create or replace function daily_digest(p_date date)
returns json language sql stable security definer set search_path = public, pg_temp as $$
  select json_build_object(
    'arrivals', coalesce((select json_agg(b.guest_name || ' (' || r.name || ')') from booking_requests b join rooms r on r.id = b.room_id where b.status = 'paid' and b.checkin = p_date), '[]'::json),
    'departures', coalesce((select json_agg(b.guest_name || ' (' || r.name || ')') from booking_requests b join rooms r on r.id = b.room_id where b.status = 'paid' and b.checkout = p_date), '[]'::json),
    'needs_review', (select count(*) from booking_requests where status = 'needs_review'),
    'refunds_due', (select count(*) from booking_requests where status = 'refund_due'),
    'requests', (select count(*) from booking_requests where status = 'requested'))
$$;

-- guest status page: refunds and cancellations
create or replace function get_booking_status(p_ref text, p_token text) returns json
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select json_build_object('ref', b.ref, 'status', b.status, 'room', r.name, 'checkin', b.checkin, 'checkout', b.checkout,
           'nights', b.nights, 'amount_kobo', b.amount_kobo, 'ready', (b.quote_id is null or b.veurion_booking_id is not null),
           'refund_kobo', case when b.status in ('refund_due','refunded') then b.refund_kobo end,
           'pay_url', case when b.status = 'approved' and b.pay_expires_at > now() then b.pay_url end,
           'pay_expires_at', case when b.status = 'approved' then b.pay_expires_at end)
         from booking_requests b join rooms r on r.id = b.room_id where b.ref = p_ref and b.status_token = p_token), json_build_object('error', 'not_found')) $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('cancel_paid_booking','claim_refund','finish_refund','claim_arrival_reminders','daily_digest','get_booking_status') loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
