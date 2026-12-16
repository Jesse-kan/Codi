-- Studio AI provider: the per-shop default and who may change it.
-- Runs as `authenticated` / `anon` (never superuser) so a missing GRANT or a RLS failure inside the SECURITY DEFINER
-- function would show up here. One transaction, rolled back.
-- Not run on the machine that wrote it (no Postgres 16 there): run it with `npm run test:db` where Postgres 16 exists.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'owner@shop1.test'),
  ('dddddddd-0000-0000-0000-00000000000d', 'editor@shop1.test'),
  ('eeeeeeee-0000-0000-0000-00000000000e', 'viewer@shop1.test'),
  ('cccccccc-0000-0000-0000-00000000000c', 'owner@shop2.test'),
  ('ffffffff-0000-0000-0000-00000000000f', 'stranger@else.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'editor'),
  ('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e', 'viewer'),
  ('22222222-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-00000000000c', 'owner');

create function pg_temp.errm(q text) returns text language plpgsql as $$
begin
  execute q;
  return null;
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.errm(text) to public;
-- reads the column as the superuser that created it (authenticated has no SELECT on studio_workspaces)
create function pg_temp.provider_of(w uuid) returns text language sql security definer as
  $$ select ai_provider from public.studio_workspaces where id = w $$;
grant execute on function pg_temp.provider_of(uuid) to public;

-- 0. structure: default is gemini, the check rejects anything else, the function is locked down
do $$
begin
  assert pg_temp.provider_of('11111111-0000-0000-0000-000000000001') = 'gemini', 'new shops default to gemini';
  assert (select is_nullable = 'NO' from information_schema.columns
          where table_schema = 'public' and table_name = 'studio_workspaces' and column_name = 'ai_provider'),
    'ai_provider is NOT NULL';
  assert pg_temp.errm($q$update public.studio_workspaces set ai_provider = 'openai' where id = '11111111-0000-0000-0000-000000000001'$q$)
         like '%check constraint%', 'the table check refuses an unknown provider';
  assert pg_temp.errm($q$update public.studio_workspaces set ai_provider = null where id = '11111111-0000-0000-0000-000000000001'$q$)
         like '%not-null constraint%', 'ai_provider cannot be null';
  assert (select prosecdef from pg_proc where oid = 'public.set_studio_ai_provider(uuid,text)'::regprocedure), 'SECURITY DEFINER';
  assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc
          where oid = 'public.set_studio_ai_provider(uuid,text)'::regprocedure), 'search_path pinned to empty';
  assert has_function_privilege('authenticated', 'public.set_studio_ai_provider(uuid,text)', 'execute'), 'authenticated can execute';
  assert not has_function_privilege('anon', 'public.set_studio_ai_provider(uuid,text)', 'execute'), 'anon cannot execute';
  assert not has_function_privilege('public', 'public.set_studio_ai_provider(uuid,text)', 'execute'), 'public cannot execute';
end $$;

-- anon is denied
set local role anon;
do $$
begin
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude')$q$)
         like 'permission denied%', 'anon must be denied';
end $$;
reset role;

-- 1. the owner changes it, both ways; a bad value is refused; an unknown shop is FORBIDDEN (is_shop_owner is false)
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
begin
  assert public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude') = '{"ai_provider": "claude"}'::jsonb,
    'owner sets claude';
  assert pg_temp.provider_of('11111111-0000-0000-0000-000000000001') = 'claude', 'claude stored';
  assert public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'gemini') = '{"ai_provider": "gemini"}'::jsonb,
    'owner sets gemini';
  assert pg_temp.provider_of('11111111-0000-0000-0000-000000000001') = 'gemini', 'gemini stored';
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'openai')$q$) = 'INVALID_PROVIDER', 'unknown provider';
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'Claude')$q$) = 'INVALID_PROVIDER', 'case matters';
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', null)$q$) = 'INVALID_PROVIDER', 'null provider';
  assert pg_temp.errm($q$select public.set_studio_ai_provider(null, 'claude')$q$) = 'FORBIDDEN', 'null shop';
  assert pg_temp.provider_of('11111111-0000-0000-0000-000000000001') = 'gemini', 'refused calls changed nothing';
  -- owner of shop 1 cannot touch shop 2
  assert pg_temp.errm($q$select public.set_studio_ai_provider('22222222-0000-0000-0000-000000000002', 'claude')$q$) = 'FORBIDDEN', 'other shop';
  assert pg_temp.provider_of('22222222-0000-0000-0000-000000000002') = 'gemini', 'other shop untouched';
  -- no direct write either
  assert pg_temp.errm($q$update public.studio_workspaces set ai_provider = 'claude'$q$) like 'permission denied%', 'no direct update';
end $$;

-- 2. editor, viewer, owner of another shop and a stranger are all refused
set local request.jwt.claim.sub = 'dddddddd-0000-0000-0000-00000000000d';
do $$
begin
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude')$q$) = 'FORBIDDEN', 'editor refused';
end $$;
set local request.jwt.claim.sub = 'eeeeeeee-0000-0000-0000-00000000000e';
do $$
begin
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude')$q$) = 'FORBIDDEN', 'viewer refused';
end $$;
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
begin
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude')$q$) = 'FORBIDDEN', 'owner of shop 2 refused on shop 1';
end $$;
set local request.jwt.claim.sub = 'ffffffff-0000-0000-0000-00000000000f';
do $$
begin
  assert pg_temp.errm($q$select public.set_studio_ai_provider('11111111-0000-0000-0000-000000000001', 'claude')$q$) = 'FORBIDDEN', 'stranger refused';
end $$;
reset role;
do $$
begin
  assert pg_temp.provider_of('11111111-0000-0000-0000-000000000001') = 'gemini', 'still gemini after every refusal';
end $$;

rollback;
