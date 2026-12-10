-- Run after 004. Safe to re-run.
-- Browser-edited site content (rooms text, photos, contact details). One row, key = 'site'. Holds only the edited fields.
create table if not exists site_content (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table site_content enable row level security;
revoke all on site_content from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on site_content from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on site_content from authenticated'; end if;
end $$;

-- Public bucket for photos uploaded in the admin. Anyone can view a photo by its link; only the server (service role) can upload.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('site-images', 'site-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set public = true, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
