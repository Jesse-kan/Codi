-- Rollback for 20261221000100_studio_connect_durable.sql.
-- Connections without an expiry are marked expired so the old 1-hour code asks to reconnect.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'studio-connect-upkeep') then
    perform cron.unschedule('studio-connect-upkeep');
  end if;
end $$;
drop function if exists public.run_studio_connect_upkeep();
update public.studio_connections set expires_at = now() where expires_at is null;
alter table public.studio_connections
  drop constraint if exists studio_connections_status_check,
  drop column if exists checked_at,
  drop column if exists last_error,
  drop column if exists status,
  alter column expires_at set not null;
