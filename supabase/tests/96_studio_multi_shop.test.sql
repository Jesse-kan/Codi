-- Studio multi-shop (GĐ3): my_studio_workspaces() and create_my_shop().
-- Calls run as `authenticated` (never superuser) so a missing GRANT shows up here. Tables are inspected as the
-- superuser (`reset role`) because authenticated has no read access to studio_workspaces. One transaction, rolled back.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-0000000000a1', 'owner@shop1.test'),
  ('bbbbbbbb-0000-0000-0000-0000000000b1', 'viewer@shop2.test'),
  ('dddddddd-0000-0000-0000-0000000000d1', 'nobody@nowhere.test'),
  ('eeeeeeee-0000-0000-0000-0000000000e1', 'editor@shop3.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-0000000000a1', 'Shop Mot'),
  ('22222222-0000-0000-0000-0000000000b2', 'Shop Hai'),
  ('33333333-0000-0000-0000-0000000000c3', 'Shop Ba'),
  ('66666666-0000-0000-0000-0000000000f6', 'AAA Editor Shop');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'owner'),
  -- sorts before 'Shop Mot' by name, but the person is only an editor there: owners must still come first
  ('66666666-0000-0000-0000-0000000000f6', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'editor'),
  ('22222222-0000-0000-0000-0000000000b2', 'bbbbbbbb-0000-0000-0000-0000000000b1', 'viewer'),
  ('33333333-0000-0000-0000-0000000000c3', 'eeeeeeee-0000-0000-0000-0000000000e1', 'editor');

create function pg_temp.errm(q text) returns text language plpgsql as $$
begin
  execute q;
  return null;
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.errm(text) to public;

-- Row counts of the three tables create_my_shop writes, as one text, to prove a refused call leaves nothing behind.
-- Reads the tables as the superuser: callers switch to `reset role` first.
create function pg_temp.counts() returns text language sql as $$
  select (select count(*) from public.studio_workspaces)::text || '/'
      || (select count(*) from public.studio_members)::text || '/'
      || (select count(*) from public.shop_settings)::text
$$;
grant execute on function pg_temp.counts() to public;

-- Order contract of my_studio_workspaces(): owners first, then by shop name, then by workspace id.
create function pg_temp.assert_list_order() returns void language plpgsql as $$
declare bad text;
begin
  select format('row %s (%s, %s, %s) before row %s (%s, %s, %s)', a.n, a.role, a.shop_name, a.workspace_id, b.n, b.role, b.shop_name, b.workspace_id)
    into bad
    from public.my_studio_workspaces() with ordinality as a(workspace_id, shop_name, role, n)
    join public.my_studio_workspaces() with ordinality as b(workspace_id, shop_name, role, n) on b.n = a.n + 1
   where (a.role <> 'owner' and b.role = 'owner')
      or ((a.role = 'owner') = (b.role = 'owner') and a.shop_name > b.shop_name)
      or ((a.role = 'owner') = (b.role = 'owner') and a.shop_name = b.shop_name and a.workspace_id > b.workspace_id)
   limit 1;
  if bad is not null then raise exception 'my_studio_workspaces order wrong: %', bad; end if;
end $$;
grant execute on function pg_temp.assert_list_order() to public;

-- 0. structure: SECURITY DEFINER, empty search_path, EXECUTE only for authenticated and service_role
do $$
declare f text;
begin
  foreach f in array array['public.my_studio_workspaces()', 'public.create_my_shop(text)'] loop
    if not (select prosecdef from pg_proc where oid = f::regprocedure) then
      raise exception 'not security definer: %', f;
    end if;
    if not exists (select 1 from pg_proc p where p.oid = f::regprocedure and p.proconfig @> array['search_path=""']) then
      raise exception 'search_path not empty: %', f;
    end if;
    if has_function_privilege('anon', f, 'execute') then
      raise exception 'anon may execute: %', f;
    end if;
    if not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'authenticated may not execute: %', f;
    end if;
  end loop;
end $$;

-- 1. lists: the owner sees both memberships, owner shop first even though the editor shop sorts first by name;
--    a viewer of shop 2 sees ONLY shop 2 (no leak of shop 1); a person with no membership sees nothing.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$
declare names text; roles text;
begin
  select string_agg(shop_name, ',' order by n), string_agg(role, ',' order by n)
    into names, roles
    from public.my_studio_workspaces() with ordinality as t(workspace_id, shop_name, role, n);
  if names <> 'Shop Mot,AAA Editor Shop' or roles <> 'owner,editor' then
    raise exception 'owner list wrong (owner shop must come first): names=%, roles=%', names, roles;
  end if;
  perform pg_temp.assert_list_order();
end $$;

set local request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-0000000000b1';
do $$
declare n int; w uuid;
begin
  select count(*), max(workspace_id::text)::uuid into n, w from public.my_studio_workspaces();
  if n <> 1 or w <> '22222222-0000-0000-0000-0000000000b2' then
    raise exception 'viewer must see only shop 2: n=%, ws=%', n, w;
  end if;
end $$;

set local request.jwt.claim.sub = 'dddddddd-0000-0000-0000-0000000000d1';
do $$
begin
  if (select count(*) from public.my_studio_workspaces()) <> 0 then
    raise exception 'a person with no membership must see no shop';
  end if;
end $$;

-- 2. only an owner may create: a viewer of shop 2, a person who is a member of NOTHING, and a person who is only
--    an editor of shop 3 all get FORBIDDEN and leave no row behind.
reset role;
do $$ begin perform set_config('t.counts', pg_temp.counts(), true); end $$;
set local role authenticated;
do $$
declare uid text;
begin
  foreach uid in array array['bbbbbbbb-0000-0000-0000-0000000000b1', 'dddddddd-0000-0000-0000-0000000000d1', 'eeeeeeee-0000-0000-0000-0000000000e1'] loop
    perform set_config('request.jwt.claim.sub', uid, true);
    if pg_temp.errm($q$ select public.create_my_shop('Shop Mới') $q$) is distinct from 'FORBIDDEN' then
      raise exception 'user % creating a shop must fail with FORBIDDEN', uid;
    end if;
  end loop;
end $$;
reset role;
do $$
begin
  if pg_temp.counts() <> current_setting('t.counts') then
    raise exception 'FORBIDDEN calls must not leave rows: before %, after %', current_setting('t.counts'), pg_temp.counts();
  end if;
  if exists (select 1 from public.studio_workspaces where name = 'Shop Mới') then
    raise exception 'FORBIDDEN call must not leave a shop row';
  end if;
end $$;

-- 3. owner creates a shop: name cleaned, owner membership and shop_settings written, a fresh state (revision 0 with
--    the keys products, drafts, settings), and the shop appears in the list.
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$ begin perform set_config('t.new_ws', public.create_my_shop('   Shop    Mới  ')->>'workspace_id', true); end $$;
reset role;
do $$
declare ws uuid := current_setting('t.new_ws')::uuid; w record;
begin
  if not exists (select 1 from public.studio_members where workspace_id = ws and user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1' and role = 'owner') then
    raise exception 'creator is not owner of the new shop';
  end if;
  if not exists (select 1 from public.shop_settings where workspace_id = ws and shop_name = 'Shop Mới') then
    raise exception 'shop_settings row missing or name not cleaned';
  end if;
  select * into w from public.studio_workspaces where id = ws;
  if w.name <> 'Shop Mới' then raise exception 'name not cleaned: %', w.name; end if;
  if w.revision <> 0 then raise exception 'new shop must start at revision 0, got %', w.revision; end if;
  if not (w.state ? 'products' and w.state ? 'drafts' and w.state ? 'settings') then
    raise exception 'new shop state must have products, drafts and settings: %', w.state;
  end if;
  if jsonb_typeof(w.state->'products') <> 'array' or jsonb_typeof(w.state->'drafts') <> 'array' then
    raise exception 'products and drafts must be arrays: %', w.state;
  end if;
  if w.state->'settings'->>'shopName' <> 'Shop Mới' then raise exception 'settings.shopName missing: %', w.state; end if;
end $$;
set local role authenticated;
do $$
begin
  if (select count(*) from public.my_studio_workspaces()) <> 3 then
    raise exception 'owner should now see 3 shops, got %', (select count(*) from public.my_studio_workspaces());
  end if;
  perform pg_temp.assert_list_order();
end $$;

-- 4. name rules, and a refused name leaves no row
reset role;
do $$ begin perform set_config('t.counts', pg_temp.counts(), true); end $$;
set local role authenticated;
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('   ') $q$) is distinct from 'INVALID_NAME' then
    raise exception 'blank name must fail with INVALID_NAME';
  end if;
  if pg_temp.errm($q$ select public.create_my_shop(null) $q$) is distinct from 'INVALID_NAME' then
    raise exception 'null name must fail with INVALID_NAME';
  end if;
  if pg_temp.errm($q$ select public.create_my_shop(repeat('x', 121)) $q$) is distinct from 'INVALID_NAME' then
    raise exception '121 characters must fail with INVALID_NAME';
  end if;
end $$;
reset role;
do $$
begin
  if pg_temp.counts() <> current_setting('t.counts') then
    raise exception 'INVALID_NAME calls must not leave rows: before %, after %', current_setting('t.counts'), pg_temp.counts();
  end if;
end $$;
set local role authenticated;
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop(repeat('x', 120)) $q$) is not null then
    raise exception '120 characters must be accepted';
  end if;
end $$;

-- 5. limit: the person owns 3 shops now (Shop Mot, Shop Mới, the 120-character one). Create 7 more THROUGH
--    create_my_shop (two with the same name, to test the id tie-break) to reach exactly 10 owned shops: every one of
--    them must succeed. The editor membership on 'AAA Editor Shop' does not count towards the limit.
do $$
declare i int;
begin
  for i in 1..5 loop
    perform public.create_my_shop('Limit ' || i);
  end loop;
  perform public.create_my_shop('Same');
  perform public.create_my_shop('Same');
end $$;
reset role;
do $$
declare owned int;
begin
  select count(*) into owned from public.studio_members where user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1' and role = 'owner';
  if owned <> 10 then raise exception 'expected exactly 10 owned shops, got %', owned; end if;
end $$;
do $$ begin perform set_config('t.counts', pg_temp.counts(), true); end $$;
set local role authenticated;
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('Shop thứ 11') $q$) is distinct from 'SHOP_LIMIT' then
    raise exception 'the 11th owned shop must fail with SHOP_LIMIT';
  end if;
  if (select count(*) from public.my_studio_workspaces()) <> 11 then
    raise exception '10 owned shops plus 1 editor membership should be listed, got %', (select count(*) from public.my_studio_workspaces());
  end if;
  -- owners first, then by name, then by id; the two 'Same' shops are told apart by id
  perform pg_temp.assert_list_order();
  if (select count(*) from public.my_studio_workspaces() where shop_name = 'Same') <> 2 then
    raise exception 'the two Same shops must both be listed';
  end if;
  if (select role from public.my_studio_workspaces() with ordinality as t(workspace_id, shop_name, role, n) order by n desc limit 1) <> 'editor' then
    raise exception 'the editor-only shop must be last';
  end if;
end $$;
reset role;
do $$
begin
  if pg_temp.counts() <> current_setting('t.counts') then
    raise exception 'SHOP_LIMIT call must not leave rows: before %, after %', current_setting('t.counts'), pg_temp.counts();
  end if;
  if exists (select 1 from public.studio_workspaces where name = 'Shop thứ 11') then
    raise exception 'SHOP_LIMIT call must not leave a shop row';
  end if;
end $$;

-- 6. no caller: NOT_AUTHENTICATED, and no shops listed
set local role authenticated;
set local request.jwt.claim.sub = '';
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('Shop ẩn danh') $q$) is distinct from 'NOT_AUTHENTICATED' then
    raise exception 'anonymous create must fail with NOT_AUTHENTICATED';
  end if;
  if (select count(*) from public.my_studio_workspaces()) <> 0 then
    raise exception 'no caller must list no shop';
  end if;
end $$;

rollback;
