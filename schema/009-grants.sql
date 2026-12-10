-- Run after 008. Safe to re-run.
-- Newer Supabase projects no longer give service_role access to new tables automatically.
-- Our other files revoke access from the public roles; this gives the server (service_role) the access it needs.
-- anon and authenticated stay locked out.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant usage on schema public to service_role';
    execute 'grant select, insert, update, delete on all tables in schema public to service_role';
    execute 'grant usage, select on all sequences in schema public to service_role';
    execute 'grant execute on all functions in schema public to service_role';
    -- so tables created by later migrations are covered too
    execute 'alter default privileges in schema public grant select, insert, update, delete on tables to service_role';
    execute 'alter default privileges in schema public grant usage, select on sequences to service_role';
  end if;
end $$;
