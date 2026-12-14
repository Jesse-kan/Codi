-- Daily refresh of public.fx_rates: pg_cron -> run_fx_rates_refresh() -> pg_net -> fx-rates Edge Function.
-- The function URL and key live in Vault (fx_rates_url, fx_rates_key); never in this file.

-- 1. Extensions, only where installable (the local test harness stubs the cron/net schemas).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
end $$;

-- 2. Helper run by cron.
create or replace function public.run_fx_rates_refresh() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_url text;
  v_key text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'fx_rates_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'fx_rates_key';
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then
    raise warning 'fx_rates_secrets_missing';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-fx-key', v_key)
  );
end $$;

revoke all on function public.run_fx_rates_refresh() from public, anon, authenticated;
grant execute on function public.run_fx_rates_refresh() to postgres, service_role;

-- 3. Schedule: 18:05 UTC = 01:05 Asia/Ho_Chi_Minh, idempotent.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'fx-rates-daily') then
    perform cron.unschedule('fx-rates-daily');
  end if;
  perform cron.schedule('fx-rates-daily', '5 18 * * *', 'select public.run_fx_rates_refresh()');
end $$;
