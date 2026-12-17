-- Studio multi-shop (GĐ3): my_studio_workspaces() and create_my_shop().
-- Calls run as `authenticated` (never superuser) so a missing GRANT shows up here. One transaction, rolled back.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-0000000000a1', 'owner@shop1.test'),
  ('bbbbbbbb-0000-0000-0000-0000000000b1', 'viewer@shop2.test'),
  ('cccccccc-0000-0000-0000-0000000000c1', 'busy@shop.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-0000000000a1', 'Shop Một'),
  ('22222222-0000-0000-0000-0000000000b2', 'Shop Hai');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-0000000000a1', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'owner'),
  ('22222222-0000-0000-0000-0000000000b2', 'bbbbbbbb-0000-0000-0000-0000000000b1', 'viewer');

create function pg_temp.errm(q text) returns text language plpgsql as $$
begin
  execute q;
  return null;
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.errm(text) to public;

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

-- 1. owner sees their own shop with role owner; a viewer of shop 2 sees ONLY shop 2 (no shop 1 leaks)
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$
declare n int; r text;
begin
  select count(*), max(role) into n, r from public.my_studio_workspaces();
  if n <> 1 or r <> 'owner' then raise exception 'owner list wrong: n=%, role=%', n, r; end if;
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

-- 2. a viewer (no owned shop) cannot create a shop
set local request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-0000000000b1';
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('Shop Mới') $q$) is distinct from 'FORBIDDEN' then
    raise exception 'viewer creating a shop must fail with FORBIDDEN';
  end if;
end $$;
do $$
begin
  if exists (select 1 from public.studio_workspaces where name = 'Shop Mới') then
    raise exception 'FORBIDDEN call must not leave a shop row';
  end if;
end $$;

-- 3. owner creates a shop: name cleaned, owner membership and shop_settings written, shop appears in the list
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$
declare res jsonb; ws uuid; cnt int;
begin
  res := public.create_my_shop('   Shop    Mới  ');
  if res->>'shop_name' <> 'Shop Mới' then raise exception 'name not cleaned: %', res->>'shop_name'; end if;
  ws := (res->>'workspace_id')::uuid;
  if not exists (select 1 from public.studio_members where workspace_id = ws and user_id = 'aaaaaaaa-0000-0000-0000-0000000000a1' and role = 'owner') then
    raise exception 'creator is not owner of the new shop';
  end if;
  if not exists (select 1 from public.shop_settings where workspace_id = ws and shop_name = 'Shop Mới') then
    raise exception 'shop_settings row missing';
  end if;
  select count(*) into cnt from public.my_studio_workspaces();
  if cnt <> 2 then raise exception 'owner should now see 2 shops, got %', cnt; end if;
end $$;

-- 4. name rules
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('   ') $q$) is distinct from 'INVALID_NAME' then
    raise exception 'blank name must fail with INVALID_NAME';
  end if;
  if pg_temp.errm($q$ select public.create_my_shop(repeat('x', 121)) $q$) is distinct from 'INVALID_NAME' then
    raise exception '121 characters must fail with INVALID_NAME';
  end if;
  if pg_temp.errm($q$ select public.create_my_shop(repeat('x', 120)) $q$) is not null then
    raise exception '120 characters must be accepted';
  end if;
end $$;

-- 5. limit: an owner with 10 owned shops cannot create an 11th (superuser fills the memberships first)
reset role;
insert into public.studio_workspaces(id, name)
  select ('33333333-0000-0000-0000-00000000000' || g::text)::uuid, 'Thêm ' || g from generate_series(1, 8) g;
insert into public.studio_members(workspace_id, user_id, role)
  select ('33333333-0000-0000-0000-00000000000' || g::text)::uuid, 'aaaaaaaa-0000-0000-0000-0000000000a1', 'owner'
    from generate_series(1, 8) g;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('Shop thứ 11') $q$) is distinct from 'SHOP_LIMIT' then
    raise exception 'an 11th owned shop must fail with SHOP_LIMIT';
  end if;
end $$;

-- 6. no caller: NOT_AUTHENTICATED
set local request.jwt.claim.sub = '';
do $$
begin
  if pg_temp.errm($q$ select public.create_my_shop('Shop ẩn danh') $q$) is distinct from 'NOT_AUTHENTICATED' then
    raise exception 'anonymous create must fail with NOT_AUTHENTICATED';
  end if;
end $$;

rollback;
