-- Run after 003. Safe to re-run.
alter table booking_requests add column if not exists fulfil_started_at timestamptz;
create or replace function claim_fulfilment(p_ref text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare c int; begin
  update booking_requests set fulfil_started_at = now() where ref = p_ref and status = 'paid' and veurion_booking_id is null and fulfil_started_at is null;
  get diagnostics c = row_count; return c > 0; end $$;

-- "ready" is true once the Veurion booking exists (or the booking never needed one), so the page never says "confirmed" too early
create or replace function get_booking_status(p_ref text, p_token text) returns json
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select json_build_object('ref', b.ref, 'status', b.status, 'room', r.name, 'checkin', b.checkin, 'checkout', b.checkout,
           'nights', b.nights, 'amount_kobo', b.amount_kobo, 'ready', (b.quote_id is null or b.veurion_booking_id is not null),
           'pay_url', case when b.status = 'approved' and b.pay_expires_at > now() then b.pay_url end,
           'pay_expires_at', case when b.status = 'approved' then b.pay_expires_at end)
         from booking_requests b join rooms r on r.id = b.room_id where b.ref = p_ref and b.status_token = p_token), json_build_object('error', 'not_found')) $$;

create table if not exists site_promos (
  slug text primary key check (slug ~ '^[a-z0-9-]{2,60}$'),
  title text not null, banner_text text, body text, image_url text, cta_label text default 'Book now',
  starts_at timestamptz, ends_at timestamptz, published boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table site_promos enable row level security;
revoke all on site_promos from public;
do $$ declare f record; begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on site_promos from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on site_promos from authenticated'; end if;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('claim_fulfilment', 'get_booking_status') loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop; end $$;
