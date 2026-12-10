-- Veurion integration tables. Run after ulo-booking-requests.sql. Safe to re-run.
create table if not exists stay_quotes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes',
  checkin date not null, checkout date not null, adults int not null, children int not null default 0,
  view_data jsonb not null, company_data jsonb not null
);
-- which Veurion room type is which room on the site (fill in once the first real search is back)
create table if not exists room_map (
  veurion_room_type_id text primary key,
  site_room_id text not null references rooms(id)
);
alter table stay_quotes enable row level security;
alter table room_map    enable row level security;
revoke all on stay_quotes, room_map from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on stay_quotes, room_map from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on stay_quotes, room_map from authenticated'; end if;
end $$;
