-- Durable social connections: tokens may be non-expiring (expires_at null), each
-- connection carries a health status, and a daily pg_cron job asks studio-connect
-- to refresh Threads tokens and re-verify every account with Meta.
-- The function URL and worker token live in Vault (studio_api_url, studio_worker_token),
-- already used by studio-tick; never in this file.

alter table public.studio_connections
  alter column expires_at drop not null,
  add column if not exists status text not null default 'ok',
  add column if not exists last_error text,
  add column if not exists checked_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'studio_connections_status_check') then
    alter table public.studio_connections
      add constraint studio_connections_status_check check (status in ('ok', 'broken'));
  end if;
end $$;

create or replace function public.run_studio_connect_upkeep() returns void
language plpgsql security definer set search_path = ''
as $$
declare v_url text; v_key text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'studio_api_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'studio_worker_token';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' or v_url !~ '/studio-api$' then
    raise warning 'studio_connect_upkeep_secrets_missing';
    return;
  end if;
  perform net.http_post(
    url := regexp_replace(v_url, '/studio-api$', '/studio-connect'),
    body := '{"action":"upkeep"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := 60000
  );
end $$;

revoke all on function public.run_studio_connect_upkeep() from public, anon, authenticated;
grant execute on function public.run_studio_connect_upkeep() to postgres, service_role;

-- 19:20 UTC = 02:20 Asia/Ho_Chi_Minh, idempotent.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'studio-connect-upkeep') then
    perform cron.unschedule('studio-connect-upkeep');
  end if;
  perform cron.schedule('studio-connect-upkeep', '20 19 * * *', 'select public.run_studio_connect_upkeep()');
end $$;
