-- Run after 005. Safe to re-run.
-- Website checkouts never create a block in Veurion, so an abandoned one must not tell the desk to "remove the block".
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
    returning ref, room_id, checkin, checkout, guest_name, (approved_at is not null and quote_id is null) as was_approved
  ), ev as (
    insert into booking_events (ref, event, actor, detail)
    select ref, 'expired', 'system', json_build_object('was_approved', was_approved)::jsonb from gone
  )
  select coalesce(json_agg(gone), '[]'::json) into out from gone;
  return out;
end $$;
revoke all on function expire_stale_bookings(int) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on function expire_stale_bookings(int) from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on function expire_stale_bookings(int) from authenticated'; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute 'grant execute on function expire_stale_bookings(int) to service_role'; end if;
end $$;
