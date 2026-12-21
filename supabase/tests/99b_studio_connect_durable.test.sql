-- Durable connections: nullable expiry, status check, upkeep helper shape and privileges.
begin;
do $$
declare f text := 'public.run_studio_connect_upkeep()';
begin
  assert (select is_nullable = 'YES' from information_schema.columns
    where table_schema = 'public' and table_name = 'studio_connections' and column_name = 'expires_at'), 'nullable expiry';
  assert (select prosecdef from pg_proc where oid = f::regprocedure), 'secdef';
  assert has_function_privilege('service_role', f, 'execute'), 'service_role';
  assert not has_function_privilege('authenticated', f, 'execute'), 'authenticated';
  assert not has_function_privilege('anon', f, 'execute'), 'anon';
  assert (select prosrc from pg_proc where proname = 'run_studio_connect_upkeep') !~* 'https?://', 'no url literal';
  assert (select count(*) from cron.job where jobname = 'studio-connect-upkeep') = 1, 'job registered';
  insert into public.studio_workspaces(id, name) values ('11111111-2222-3333-4444-666666666666', 'Durable test');
  insert into public.studio_connections(workspace_id, channel, account_id, name, token_box, verified_at, expires_at)
    values ('11111111-2222-3333-4444-666666666666', 'FB', '123', 'Shop', 'box', now(), null);
  assert (select status from public.studio_connections where account_id = '123') = 'ok', 'default status';
  begin
    update public.studio_connections set status = 'weird' where account_id = '123';
    raise exception 'status check missing';
  exception when check_violation then null;
  end;
end $$;
delete from vault.secrets where name in ('studio_api_url', 'studio_worker_token');
select public.run_studio_connect_upkeep();
rollback;
