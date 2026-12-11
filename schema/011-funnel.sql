-- Run after 010. Safe to re-run.
-- Anonymous booking-funnel counts: a random per-visit id and a step name. No names, emails or phone numbers.
create table if not exists funnel_events (
  id bigserial primary key,
  sid text not null,
  event text not null,
  room text,
  created_at timestamptz not null default now()
);
create index if not exists funnel_events_idx on funnel_events (created_at, event);
alter table funnel_events enable row level security;
revoke all on funnel_events from public, anon, authenticated;
grant select, insert, update, delete on funnel_events to service_role;
grant usage, select on sequence funnel_events_id_seq to service_role;

-- visitors (distinct visit ids) who reached each step in the last p_days days
create or replace function funnel_summary(p_days int default 30) returns json
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(json_object_agg(event, n), '{}'::json)
    from (select event, count(distinct sid) n from funnel_events
           where created_at > now() - make_interval(days => greatest(1, least(p_days, 365))) group by event) t $$;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'funnel_summary' loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
