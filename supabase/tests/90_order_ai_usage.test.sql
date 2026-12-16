-- Phase 3: daily counter for AI quick entry (migration 20261217000200).
begin;

insert into auth.users(id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@shop1.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner');

-- 0. structure and grants
do $$
declare f text;
begin
  foreach f in array array['order_ai_take(uuid,integer)', 'order_ai_refund(uuid)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || f)::regprocedure), f || ' must be SECURITY DEFINER';
    assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = ('public.' || f)::regprocedure), f || ' must pin search_path';
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), f || ': anon can execute';
    assert not has_function_privilege('authenticated', 'public.' || f, 'execute'), f || ': authenticated can execute';
    assert not has_function_privilege('public', 'public.' || f, 'execute'), f || ': public can execute';
    assert has_function_privilege('service_role', 'public.' || f, 'execute'), f || ': service_role must execute';
  end loop;
  assert (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.order_ai_usage'::regclass), 'table needs forced RLS';
  assert not has_table_privilege('authenticated', 'public.order_ai_usage', 'select'), 'authenticated reads usage';
  assert not has_table_privilege('authenticated', 'public.order_ai_usage', 'insert'), 'authenticated writes usage';
  assert not has_table_privilege('anon', 'public.order_ai_usage', 'select'), 'anon reads usage';
end $$;

-- 1. counting down to the limit, then refused; the refusal does not push the counter past the limit
do $$
declare w uuid := '11111111-0000-0000-0000-000000000001'; r integer;
begin
  assert public.order_ai_take(w, 3) = 2, 'first use leaves 2';
  assert public.order_ai_take(w, 3) = 1, 'second use leaves 1';
  assert public.order_ai_take(w, 3) = 0, 'third use leaves 0';
  assert public.order_ai_take(w, 3) = -1, 'fourth use is refused';
  assert public.order_ai_take(w, 3) = -1, 'still refused';
  assert (select n from public.order_ai_usage where workspace_id = w) = 3, 'refusals are not counted';
  assert (select day from public.order_ai_usage where workspace_id = w) = (now() at time zone 'Asia/Ho_Chi_Minh')::date, 'counted on the Vietnam day';
end $$;

-- 2. another shop has its own counter
do $$
declare w2 uuid := '22222222-0000-0000-0000-000000000002';
begin
  assert public.order_ai_take(w2, 3) = 2, 'shop 2 starts fresh';
  assert (select count(*) from public.order_ai_usage) = 2, 'one row per shop and day';
end $$;

-- 3. refund gives one use back, never goes below zero, and only touches today
do $$
declare w uuid := '11111111-0000-0000-0000-000000000001'; w2 uuid := '22222222-0000-0000-0000-000000000002';
begin
  perform public.order_ai_refund(w);
  assert public.order_ai_take(w, 3) = 0, 'refunded use is available again';
  assert public.order_ai_take(w, 3) = -1, 'and only one';
  insert into public.order_ai_usage(workspace_id, day, n) values (w2, (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1, 3);
  perform public.order_ai_refund(w2);
  assert (select n from public.order_ai_usage where workspace_id = w2 and day = (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1) = 3, 'yesterday untouched';
  assert (select n from public.order_ai_usage where workspace_id = w2 and day = (now() at time zone 'Asia/Ho_Chi_Minh')::date) = 0, 'refund of 1 use -> 0';
  perform public.order_ai_refund(w2);
  assert (select n from public.order_ai_usage where workspace_id = w2 and day = (now() at time zone 'Asia/Ho_Chi_Minh')::date) = 0, 'never negative';
  assert public.order_ai_take(w2, 3) = 2, 'a new day row would start at 1 use';
end $$;

-- 4. owners cannot call the functions or read the table, even their own shop
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);
do $$
declare e text;
begin
  begin perform public.order_ai_take('11111111-0000-0000-0000-000000000001', 100); e := 'ran'; exception when insufficient_privilege then e := 'denied'; end;
  assert e = 'denied', 'owner must not call order_ai_take';
  begin perform public.order_ai_refund('11111111-0000-0000-0000-000000000001'); e := 'ran'; exception when insufficient_privilege then e := 'denied'; end;
  assert e = 'denied', 'owner must not call order_ai_refund';
  begin perform count(*) from public.order_ai_usage; e := 'ran'; exception when insufficient_privilege then e := 'denied'; end;
  assert e = 'denied', 'owner must not read the usage table';
end $$;
reset role;

-- 5. deleting a shop removes its counter
delete from public.studio_workspaces where id = '22222222-0000-0000-0000-000000000002';
do $$ begin assert (select count(*) from public.order_ai_usage where workspace_id = '22222222-0000-0000-0000-000000000002') = 0, 'cascade'; end $$;

rollback;
