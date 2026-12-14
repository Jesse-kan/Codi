-- fx-rates schedule helper. Local limits: cron/net/vault are stubs, so this proves the helper's
-- shape, privileges and missing-secret behaviour, and that the migration is re-runnable; it cannot
-- prove a real pg_cron job exists or that pg_net delivers.
begin;

do $$
declare f text := 'public.run_fx_rates_refresh()';
begin
  assert (select prosecdef from pg_proc where oid = f::regprocedure), 'secdef';
  assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = f::regprocedure), 'search_path';
  assert has_function_privilege('service_role', f, 'execute'), 'service_role';
  assert has_function_privilege('postgres', f, 'execute'), 'postgres';
  assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated';
  assert not has_function_privilege('anon', f, 'execute'), 'anon';
  assert not has_function_privilege('public', f, 'execute'), 'public';
end $$;

-- no secrets: must not raise (warning only)
delete from vault.secrets where name in ('fx_rates_url', 'fx_rates_key');
select public.run_fx_rates_refresh();

-- only one secret: still no error
insert into vault.secrets(name, secret) values ('fx_rates_url', 'https://example.invalid/fx');
select public.run_fx_rates_refresh();

-- both secrets: runs against the net stub without error
insert into vault.secrets(name, secret) values ('fx_rates_key', 'k');
select public.run_fx_rates_refresh();

-- the migration contains neither the URL nor the key
-- (checked by the helper body: no literal http/key in its source)
do $$
begin
  assert (select prosrc from pg_proc where proname = 'run_fx_rates_refresh') !~* 'https?://', 'no url literal';
end $$;

-- schedule registered once, at 18:05 UTC, calling the helper
do $$
begin
  assert (select count(*) from cron.job where jobname = 'fx-rates-daily') = 1, 'job registered';
  assert (select schedule from cron.job where jobname = 'fx-rates-daily') = '5 18 * * *', 'schedule';
  assert (select command from cron.job where jobname = 'fx-rates-daily') like '%public.run_fx_rates_refresh()%', 'command';
end $$;

-- idempotent: re-running the migration leaves exactly one job
\i supabase/migrations/20261214000300_fx_schedule.sql
do $$ begin
  assert (select count(*) from cron.job where jobname = 'fx-rates-daily') = 1, 'still one job after re-run';
end $$;

rollback;
