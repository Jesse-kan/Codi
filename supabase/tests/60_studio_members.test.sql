-- Studio members: access requests, owner approval, roles, last-owner guard.
-- Everything runs as `authenticated` / `anon` (never superuser) so a missing GRANT or a FORCE-RLS
-- failure inside a SECURITY DEFINER function would show up here. One transaction, rolled back.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@shop1.test'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@shop1.test'),
  ('cccccccc-0000-0000-0000-00000000000c', 'c@shop2.test'),
  ('dddddddd-0000-0000-0000-00000000000d', 'd-editor@shop1.test'),
  ('eeeeeeee-0000-0000-0000-00000000000e', 'e-viewer@shop1.test'),
  ('ffffffff-0000-0000-0000-00000000000f', 'f-stranger@else.test'),
  ('99999999-0000-0000-0000-000000000009', 'g-stranger@else.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'owner'),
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
-- reads membership as the superuser that created it (authenticated may only read its own studio_members row)
create function pg_temp.role_of(u uuid) returns text language sql security definer as
  $$ select role from public.studio_members where user_id = u $$;
grant execute on function pg_temp.role_of(uuid) to public;

-- 0. structure: SECURITY DEFINER, empty search_path, EXECUTE only for authenticated; no email argument
do $$
declare f text;
begin
  foreach f in array array[
    'request_studio_access(uuid)', 'list_studio_access(uuid)', 'decide_studio_access(uuid,uuid,text,text)',
    'list_studio_members(uuid)', 'set_studio_member_role(uuid,uuid,text)', 'remove_studio_member(uuid,uuid)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || f)::regprocedure), f || ' must be SECURITY DEFINER';
    assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = ('public.' || f)::regprocedure),
      f || ' must pin search_path to empty';
    assert has_function_privilege('authenticated', 'public.' || f, 'execute'), f || ': authenticated cannot execute';
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), f || ': anon can execute';
    assert not has_function_privilege('public', 'public.' || f, 'execute'), f || ': public can execute';
  end loop;
  assert (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'request_studio_access'
          and 'email' = any (p.proargnames)) = 0, 'request_studio_access must not take an email';
  assert (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.studio_access_requests'::regclass),
    'RLS enabled and forced on studio_access_requests';
end $$;

-- anon cannot call any of them
set local role anon;
do $$
declare q text;
begin
  foreach q in array array[
    $q$select public.request_studio_access('11111111-0000-0000-0000-000000000001')$q$,
    $q$select * from public.list_studio_access('11111111-0000-0000-0000-000000000001')$q$,
    $q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', gen_random_uuid(), 'reject')$q$,
    $q$select * from public.list_studio_members('11111111-0000-0000-0000-000000000001')$q$,
    $q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', gen_random_uuid(), 'viewer')$q$,
    $q$select public.remove_studio_member('11111111-0000-0000-0000-000000000001', gen_random_uuid())$q$,
    $q$select count(*) from public.studio_access_requests$q$] loop
    assert pg_temp.errm(q) like 'permission denied%', 'anon must be denied: ' || q;
  end loop;
end $$;
reset role;

-- 1. a signed-in stranger asks to join
set local role authenticated;
set local request.jwt.claim.sub = 'ffffffff-0000-0000-0000-00000000000f';
do $$
declare r jsonb;
begin
  r := public.request_studio_access('11111111-0000-0000-0000-000000000001');
  assert r = '{"status": "pending"}'::jsonb, 'stranger gets pending: ' || r::text;
  assert (select email from public.studio_access_requests where user_id = 'ffffffff-0000-0000-0000-00000000000f')
         = 'f-stranger@else.test', 'email is taken from auth.users';
  r := public.request_studio_access('11111111-0000-0000-0000-000000000001');
  assert r = '{"status": "pending"}'::jsonb, 'asking twice stays pending';
  assert (select count(*) from public.studio_access_requests) = 1, 'one row only';
  assert pg_temp.errm($q$select public.request_studio_access('33333333-0000-0000-0000-000000000003')$q$) = 'NOT_FOUND',
    'unknown shop';
  assert pg_temp.errm($q$select public.request_studio_access(null)$q$) = 'NOT_FOUND', 'null shop';

  -- a stranger is not allowed to manage anything
  assert pg_temp.errm($q$select * from public.list_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN', 'stranger list_access';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'owner')$q$)
         = 'FORBIDDEN', 'stranger cannot approve himself';
  assert pg_temp.errm($q$select * from public.list_studio_members('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN', 'stranger list_members';
  assert pg_temp.errm($q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e', 'owner')$q$)
         = 'FORBIDDEN', 'stranger set role';
  assert pg_temp.errm($q$select public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e')$q$)
         = 'FORBIDDEN', 'stranger remove';
  assert pg_temp.role_of('ffffffff-0000-0000-0000-00000000000f') is null, 'still not a member';

  -- direct writes are impossible (no INSERT/UPDATE/DELETE privilege)
  assert pg_temp.errm($q$insert into public.studio_access_requests(workspace_id, user_id, status) values ('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approved')$q$)
         like 'permission denied%', 'no direct insert';
  assert pg_temp.errm($q$update public.studio_access_requests set status = 'approved'$q$) like 'permission denied%', 'no direct update';
  assert pg_temp.errm($q$delete from public.studio_access_requests$q$) like 'permission denied%', 'no direct delete';
  assert pg_temp.errm($q$insert into public.studio_members(workspace_id, user_id, role) values ('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'owner')$q$)
         similar to '(permission denied|new row violates row-level security)%', 'no direct member insert (privilege or RLS)';
end $$;

-- a second stranger only sees their own request row
set local request.jwt.claim.sub = '99999999-0000-0000-0000-000000000009';
do $$
begin
  assert (select count(*) from public.studio_access_requests) = 0, 'other stranger sees nothing';
  perform public.request_studio_access('11111111-0000-0000-0000-000000000001');
  assert (select count(*) from public.studio_access_requests) = 1, 'sees only own row';
  assert (select email from public.studio_access_requests) = 'g-stranger@else.test', 'own email';
end $$;

-- 2. non-owner members (editor, viewer) and the owner of another shop cannot manage either
set local request.jwt.claim.sub = 'dddddddd-0000-0000-0000-00000000000d';
do $$
begin
  assert public.request_studio_access('11111111-0000-0000-0000-000000000001') = '{"status": "member", "role": "editor"}'::jsonb,
    'a member asking again gets the membership back';
  assert pg_temp.errm($q$select * from public.list_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN', 'editor list_access';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'editor')$q$)
         = 'FORBIDDEN', 'editor cannot approve';
  assert pg_temp.errm($q$select public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e')$q$)
         = 'FORBIDDEN', 'editor cannot remove';
  assert (select count(*) from public.studio_access_requests) = 0, 'editor sees no request rows';
end $$;
set local request.jwt.claim.sub = 'eeeeeeee-0000-0000-0000-00000000000e';
do $$
begin
  assert pg_temp.errm($q$select * from public.list_studio_members('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN', 'viewer list_members';
  assert pg_temp.errm($q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e', 'owner')$q$)
         = 'FORBIDDEN', 'viewer cannot promote himself';
end $$;
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
begin
  assert pg_temp.errm($q$select * from public.list_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN', 'other shop owner list';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'viewer')$q$)
         = 'FORBIDDEN', 'other shop owner cannot approve';
  assert (select count(*) from public.studio_access_requests) = 0, 'other shop owner sees no W1 requests';
end $$;

-- 3. owner A: sees the queue, approves one, rejects one
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb;
begin
  assert (select count(*) from public.studio_access_requests) = 2, 'owner reads both rows of the shop';
  assert (select count(*) from public.list_studio_access('11111111-0000-0000-0000-000000000001')) = 2, 'two pending';
  assert (select email from public.list_studio_access('11111111-0000-0000-0000-000000000001') where user_id = 'ffffffff-0000-0000-0000-00000000000f')
         = 'f-stranger@else.test', 'queue carries the email';

  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'boss')$q$)
         = 'INVALID_ROLE', 'unknown role';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve')$q$)
         = 'INVALID_ROLE', 'approve needs a role';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'maybe', 'viewer')$q$)
         = 'INVALID_DECISION', 'unknown decision';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'approve', 'viewer')$q$)
         = 'NOT_FOUND', 'no request for an existing member';
  assert pg_temp.role_of('ffffffff-0000-0000-0000-00000000000f') is null, 'failed approvals add nobody';

  r := public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'editor');
  assert r = '{"status": "approved", "role": "editor"}'::jsonb, 'approved as editor';
  assert pg_temp.role_of('ffffffff-0000-0000-0000-00000000000f') = 'editor', 'member row created with the chosen role';
  assert (select status = 'approved' and decided_by = 'aaaaaaaa-0000-0000-0000-00000000000a' and decided_at is not null and role_granted = 'editor'
          from public.studio_access_requests where user_id = 'ffffffff-0000-0000-0000-00000000000f'), 'decision recorded';
  assert pg_temp.errm($q$select public.decide_studio_access('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f', 'approve', 'owner')$q$)
         = 'ALREADY_DECIDED', 'cannot decide twice';
  assert pg_temp.role_of('ffffffff-0000-0000-0000-00000000000f') = 'editor', 'role unchanged by the retry';

  r := public.decide_studio_access('11111111-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000009', 'reject');
  assert r = '{"status": "rejected"}'::jsonb, 'rejected';
  assert pg_temp.role_of('99999999-0000-0000-0000-000000000009') is null, 'rejected is not a member';
  assert (select count(*) from public.list_studio_access('11111111-0000-0000-0000-000000000001')) = 0, 'queue is empty after deciding';

  -- members list: owners first, with emails
  assert (select count(*) from public.list_studio_members('11111111-0000-0000-0000-000000000001')) = 5, 'five members';
  assert (select role from public.list_studio_members('11111111-0000-0000-0000-000000000001') limit 1) = 'owner', 'owners first';
  assert (select email from public.list_studio_members('11111111-0000-0000-0000-000000000001') where user_id = 'ffffffff-0000-0000-0000-00000000000f')
         = 'f-stranger@else.test', 'member email';
end $$;

-- the rejected user stays rejected (cannot re-queue); the approved one is now a member
set local request.jwt.claim.sub = '99999999-0000-0000-0000-000000000009';
do $$
begin
  assert public.request_studio_access('11111111-0000-0000-0000-000000000001') = '{"status": "rejected"}'::jsonb, 'rejected stays rejected';
end $$;
set local request.jwt.claim.sub = 'ffffffff-0000-0000-0000-00000000000f';
do $$
begin
  assert public.request_studio_access('11111111-0000-0000-0000-000000000001') = '{"status": "member", "role": "editor"}'::jsonb,
    'approved user is now a member';
  assert pg_temp.errm($q$select * from public.list_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'FORBIDDEN',
    'an approved editor still cannot manage';
end $$;

-- 4. roles: change, last owner guard, remove
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
begin
  assert public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'viewer')
         = '{"role": "viewer"}'::jsonb, 'editor demoted to viewer';
  assert pg_temp.role_of('dddddddd-0000-0000-0000-00000000000d') = 'viewer', 'role stored';
  assert pg_temp.errm($q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'god')$q$)
         = 'INVALID_ROLE', 'invalid role';
  assert pg_temp.errm($q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-00000000000c', 'viewer')$q$)
         = 'NOT_FOUND', 'cannot touch a member of another shop';
  assert pg_temp.role_of('cccccccc-0000-0000-0000-00000000000c') = 'owner', 'W2 owner untouched';

  -- two owners: one may step down, the last one may not
  assert public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'viewer')
         = '{"role": "viewer"}'::jsonb, 'B demoted while A is still owner';
  assert pg_temp.errm($q$select public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'editor')$q$)
         = 'LAST_OWNER', 'last owner cannot demote himself';
  assert pg_temp.errm($q$select public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a')$q$)
         = 'LAST_OWNER', 'last owner cannot be removed';
  assert pg_temp.role_of('aaaaaaaa-0000-0000-0000-00000000000a') = 'owner', 'A is still owner';

  -- promote a viewer to owner, then the former sole owner may leave
  assert public.set_studio_member_role('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'owner')
         = '{"role": "owner"}'::jsonb, 'B promoted back to owner';
  assert public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b') = '{"removed": true}'::jsonb,
    'one of two owners can be removed';

  -- remove a normal member; the removed person cannot re-queue
  assert public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f') = '{"removed": true}'::jsonb,
    'editor removed';
  assert pg_temp.role_of('ffffffff-0000-0000-0000-00000000000f') is null, 'gone from members';
  assert (select status from public.studio_access_requests where user_id = 'ffffffff-0000-0000-0000-00000000000f') = 'rejected', 'removal is recorded';
  assert pg_temp.errm($q$select public.remove_studio_member('11111111-0000-0000-0000-000000000001', 'ffffffff-0000-0000-0000-00000000000f')$q$)
         = 'NOT_FOUND', 'removing twice';
end $$;
set local request.jwt.claim.sub = 'ffffffff-0000-0000-0000-00000000000f';
do $$
begin
  assert public.request_studio_access('11111111-0000-0000-0000-000000000001') = '{"status": "rejected"}'::jsonb, 'removed person cannot re-queue';
end $$;

-- the sole owner of W2 is protected too (also from himself)
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
begin
  assert pg_temp.errm($q$select public.remove_studio_member('22222222-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-00000000000c')$q$)
         = 'LAST_OWNER', 'sole owner of W2 cannot leave';
end $$;

-- 5. an unauthenticated JWT (no sub) cannot ask
reset role;
set local role authenticated;
set local request.jwt.claim.sub = '';
do $$
begin
  assert pg_temp.errm($q$select public.request_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'NOT_AUTHENTICATED', 'no uid';
end $$;

-- 6. the pending queue is capped
reset role;
insert into auth.users(id, email)
  select ('00000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'bulk' || g || '@x.test' from generate_series(1, 50) g;
insert into public.studio_access_requests(workspace_id, user_id, email)
  select '11111111-0000-0000-0000-000000000001', ('00000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'bulk' || g || '@x.test'
  from generate_series(1, 50) g;
set local role authenticated;
set local request.jwt.claim.sub = 'eeeeeeee-0000-0000-0000-00000000000e';
do $$
begin
  -- viewer is a member: not blocked by the cap
  assert public.request_studio_access('11111111-0000-0000-0000-000000000001')->>'status' = 'member', 'member unaffected';
end $$;
reset role;
insert into auth.users(id, email) values ('88888888-0000-0000-0000-000000000008', 'late@x.test');
set local role authenticated;
set local request.jwt.claim.sub = '88888888-0000-0000-0000-000000000008';
do $$
begin
  assert pg_temp.errm($q$select public.request_studio_access('11111111-0000-0000-0000-000000000001')$q$) = 'TOO_MANY_PENDING', '51st pending is refused';
end $$;

rollback;
