-- Run after 007. Safe to re-run.
-- 1) "Booked by hand in Veurion": when a paid website booking could not be created in Veurion automatically, staff book it in Veurion
--    and record the Veurion number here, so the booking becomes confirmed, the repair job leaves it alone and the arrival reminder works.
-- 2) Guest limits that match the website (the first seed had Comfort Zone, Super Comfort and Sanctuary wrong).

update rooms set max_guests = 2 where id in ('comfort', 'super');
update rooms set max_guests = 3 where id = 'studio';

create or replace function mark_booked_by_hand(p_ref text, p_staff text, p_vid text)
returns json language plpgsql security definer set search_path = public, pg_temp as $$
declare b booking_requests%rowtype; was text;
begin
  if p_vid is null or p_vid !~ '^[A-Za-z0-9_-]{1,40}$' then return json_build_object('success', false, 'error', 'bad_id'); end if;
  select * into b from booking_requests where ref = p_ref for update;
  if not found then return json_build_object('success', false, 'error', 'not_found'); end if;
  if b.quote_id is null then return json_build_object('success', false, 'error', 'not_web_booking'); end if;
  if b.status not in ('paid', 'needs_review') then return json_build_object('success', false, 'error', 'bad_status', 'status', b.status); end if;
  if b.veurion_booking_id is not null then return json_build_object('success', false, 'error', 'already_set'); end if;
  if b.status = 'needs_review' and b.paid_amount_kobo is distinct from b.amount_kobo then return json_build_object('success', false, 'error', 'amount_mismatch'); end if;
  was := b.status;
  update booking_requests set status = 'paid', paid_at = coalesce(paid_at, now()), veurion_booking_id = p_vid, review_reason = null,
         fulfil_started_at = coalesce(fulfil_started_at, now()), updated_at = now() where id = b.id;
  insert into booking_events (ref, event, actor, detail)
  values (b.ref, 'booked_by_hand', p_staff, json_build_object('veurion_booking_id', p_vid, 'was', was)::jsonb);
  return json_build_object('success', true, 'ref', b.ref, 'was', was, 'veurion_booking_id', p_vid);
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'mark_booked_by_hand' loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
