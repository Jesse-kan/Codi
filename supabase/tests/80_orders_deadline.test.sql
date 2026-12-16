-- Orders phase 1: order date, lead days, due date and the "Cần check" list (migration 20261217000100).
-- Runs as `authenticated` / `anon` (never superuser) except where a row is forced into a state.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@shop1.test'),
  ('cccccccc-0000-0000-0000-00000000000c', 'c@shop2.test'),
  ('dddddddd-0000-0000-0000-00000000000d', 'd-editor@shop1.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'editor'),
  ('22222222-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-00000000000c', 'owner');

create function pg_temp.err(q text) returns jsonb language plpgsql as $$
declare m text; d text;
begin
  execute q;
  return null;
exception when others then
  get stacked diagnostics m = message_text, d = pg_exception_detail;
  return jsonb_build_object('m', m, 'd', d);
end $$;
create function pg_temp.errm(q text) returns text language sql as $$ select pg_temp.err(q)->>'m' $$;
-- save_order on shop 1 with a payload built from text
create function pg_temp.mk(p text) returns jsonb language sql as
  $$ select public.save_order('11111111-0000-0000-0000-000000000001', p::jsonb, null) $$;
create function pg_temp.items(today date) returns jsonb language sql as
  $$ select public.orders_to_check('11111111-0000-0000-0000-000000000001', today)->'items' $$;
-- order codes of the list, in order, comma separated
create function pg_temp.codes(today date) returns text language sql as
  $$ select coalesce(string_agg(e->>'order_code', ',' order by ord), '')
     from jsonb_array_elements(pg_temp.items(today)) with ordinality t(e, ord) $$;
grant execute on function pg_temp.err(text), pg_temp.errm(text), pg_temp.mk(text), pg_temp.items(date), pg_temp.codes(date) to public;

-- 0. structure and grants
do $$
declare f text;
begin
  foreach f in array array['save_order(uuid,jsonb,integer)', 'orders_to_check(uuid,date)', '_orders_to_check(uuid,date)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || f)::regprocedure), f || ' must be SECURITY DEFINER';
    assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = ('public.' || f)::regprocedure),
      f || ' must pin search_path to empty';
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), f || ': anon can execute';
    assert not has_function_privilege('public', 'public.' || f, 'execute'), f || ': public can execute';
  end loop;
  assert has_function_privilege('authenticated', 'public.orders_to_check(uuid,date)', 'execute'), 'authenticated runs orders_to_check';
  assert not has_function_privilege('authenticated', 'public._orders_to_check(uuid,date)', 'execute'), 'authenticated must not run the internal list';
  assert has_function_privilege('service_role', 'public._orders_to_check(uuid,date)', 'execute'), 'service_role runs the internal list';
  assert not has_function_privilege('authenticated', 'public._today_vn()', 'execute'), 'helper not exposed';
  assert (select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'orders'
            and column_name in ('ordered_at', 'lead_days', 'due_date')) = 3, 'three new columns';
  assert (select is_generated = 'ALWAYS' from information_schema.columns
          where table_schema = 'public' and table_name = 'orders' and column_name = 'due_date'), 'due_date is generated';
end $$;

-- 1. a row inserted without ordered_at (import path) takes it from created_at in Vietnam time
-- 23:30 UTC on 14/12 is 06:30 on 15/12 in Vietnam
insert into public.orders(id, workspace_id, order_code, customer_token, created_at)
  values ('99999999-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 'OLD1', 'tok-old-1', '2026-12-14 23:30:00+00');
insert into public.orders(id, workspace_id, order_code, customer_token)
  values ('99999999-0000-0000-0000-000000000002', '11111111-0000-0000-0000-000000000001', 'OLD2', 'tok-old-2');
do $$
begin
  assert (select ordered_at from public.orders where order_code = 'OLD1') = date '2026-12-15', 'ordered_at from created_at in VN time';
  assert (select lead_days is null and due_date is null from public.orders where order_code = 'OLD1'), 'old order has no deadline';
  assert (select ordered_at from public.orders where order_code = 'OLD2') = (now() at time zone 'Asia/Ho_Chi_Minh')::date, 'ordered_at defaults to today VN';
end $$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';

-- 2. create: defaults, explicit values, no deadline
do $$
declare r jsonb;
begin
  r := pg_temp.mk('{"order_code":"N-DEF"}');
  assert (r->>'ordered_at')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date and (r->>'lead_days')::int = 9, 'create defaults: today VN and 9 days';
  assert (r->>'due_date')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date + 9, 'due_date = ordered_at + 9';
  r := pg_temp.mk('{"order_code":"CD-16","ordered_at":"2026-12-16","lead_days":9}');
  assert r->>'due_date' = '2026-12-25', 'ordered 16/12 + 9 days = 25/12: ' || (r->>'due_date');
  r := pg_temp.mk('{"order_code":"N-NONE","lead_days":null}');
  assert r->'lead_days' = 'null'::jsonb and r->'due_date' = 'null'::jsonb, 'explicit null lead_days = no deadline';
  assert (select ordered_at from public.orders where order_code = 'N-NONE') = (now() at time zone 'Asia/Ho_Chi_Minh')::date, 'ordered_at still defaulted';
end $$;

-- 3. validation (a refused call leaves nothing behind)
do $$
declare q text; bad text; code text;
begin
  for bad, code in values
    ('"lead_days":0', 'INVALID_LEAD_DAYS'), ('"lead_days":121', 'INVALID_LEAD_DAYS'), ('"lead_days":-3', 'INVALID_LEAD_DAYS'),
    ('"lead_days":9.5', 'INVALID_LEAD_DAYS'), ('"lead_days":"9"', 'INVALID_LEAD_DAYS'), ('"lead_days":true', 'INVALID_LEAD_DAYS'),
    ('"ordered_at":"2999-01-01"', 'INVALID_ORDERED_AT'), ('"ordered_at":"2019-12-31"', 'INVALID_ORDERED_AT'),
    ('"ordered_at":"abc"', 'INVALID_ORDERED_AT'), ('"ordered_at":"2026-13-45"', 'INVALID_ORDERED_AT'),
    ('"ordered_at":"2026-02-30"', 'INVALID_ORDERED_AT'), ('"ordered_at":null', 'INVALID_ORDERED_AT'),
    ('"ordered_at":20261216', 'INVALID_ORDERED_AT') loop
    q := format($f$select pg_temp.mk('{"order_code":"BAD","%s"}')$f$, '') ;
    q := 'select pg_temp.mk(' || quote_literal('{"order_code":"BAD",' || bad || '}') || ')';
    assert pg_temp.errm(q) = code, 'payload ' || bad || ' must give ' || code || ', got ' || coalesce(pg_temp.errm(q), 'no error');
  end loop;
  assert (select count(*) from public.orders where order_code = 'BAD') = 0, 'refused creates leave nothing';
  -- boundaries accepted
  perform pg_temp.mk('{"order_code":"B1","lead_days":1,"ordered_at":"2020-01-01"}');
  perform pg_temp.mk('{"order_code":"B120","lead_days":120}');
  -- today (VN) is accepted, tomorrow is not
  perform pg_temp.mk(format('{"order_code":"BTODAY","ordered_at":"%s"}', (now() at time zone 'Asia/Ho_Chi_Minh')::date::text));
  assert pg_temp.errm(format($f$select pg_temp.mk('{"order_code":"BTOM","ordered_at":"%s"}')$f$, ((now() at time zone 'Asia/Ho_Chi_Minh')::date + 1)::text))
         = 'INVALID_ORDERED_AT', 'tomorrow refused';
end $$;

-- 4. the list: acceptance scenarios (order placed 16/12, 9 days, due 25/12)
reset role;
delete from public.orders where order_code in ('N-DEF', 'N-NONE', 'B1', 'B120', 'BTODAY');
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb;
begin
  assert pg_temp.codes('2026-12-22') = '', '3 days left is not in the list';
  r := pg_temp.items('2026-12-23')->0;
  assert r->>'order_code' = 'CD-16' and r->>'state' = 'soon' and (r->>'days_left')::int = 2 and (r->>'days_late')::int = 0, '23/12: soon, 2 days left';
  r := pg_temp.items('2026-12-25')->0;
  assert r->>'state' = 'soon' and (r->>'days_left')::int = 0, '25/12 (due today): soon, not overdue';
  r := pg_temp.items('2026-12-26')->0;
  assert r->>'state' = 'overdue' and (r->>'days_late')::int = 1 and (r->>'days_left')::int = 0, '26/12: overdue by 1 day';
  assert r->>'due_date' = '2026-12-25', 'due date shown';
  assert not (r ? 'customer_phone' or r ? 'profit' or r ? 'notes' or r ? 'sale_price'), 'no phone, profit, notes or price in the list';
  -- the old orders (no deadline) are never listed but are counted
  assert pg_temp.codes('2026-12-26') = 'CD-16', 'orders without lead_days are not listed';
  assert (public.orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')->>'no_deadline')::int = 2, 'two orders without a deadline counted';
  assert public.orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')->>'today' = '2026-12-26', 'echoes the day used';
  -- default p_today = today in Vietnam: nothing is due yet for an order placed today (9 days left)
  assert (public.orders_to_check('11111111-0000-0000-0000-000000000001')->>'today')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date, 'default day is today VN';
end $$;

-- 5. leaving the list: step 4 (arrived), cancelled, completed
reset role;
do $$
declare r jsonb; i uuid;
begin
  null;
end $$;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb; v int;
begin
  -- arrived at the warehouse
  r := pg_temp.mk('{"order_code":"ARR","ordered_at":"2026-12-01","lead_days":5}');
  assert pg_temp.codes('2026-12-26') = 'ARR,CD-16' or pg_temp.codes('2026-12-26') = 'CD-16,ARR', 'ARR is listed (overdue)';
  perform public.set_step((r->>'id')::uuid, 4, 0, (r->>'version')::int);
  assert pg_temp.codes('2026-12-26') = 'CD-16', 'step 4 leaves the list';
  -- cancelled
  r := pg_temp.mk('{"order_code":"CAN","ordered_at":"2026-12-01","lead_days":5}');
  assert pg_temp.codes('2026-12-26') like '%CAN%', 'CAN listed before cancel';
  perform public.cancel_order((r->>'id')::uuid, (r->>'version')::int);
  assert pg_temp.codes('2026-12-26') = 'CD-16', 'cancelled leaves the list';
end $$;
reset role;
insert into public.orders(workspace_id, order_code, customer_token, ordered_at, lead_days, status, tracking_step)
  values ('11111111-0000-0000-0000-000000000001', 'DONE', 'tok-done', '2026-12-01', 5, 'completed', 3);
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
begin
  assert pg_temp.codes('2026-12-26') = 'CD-16', 'completed leaves the list';
end $$;

-- 6. ordering: overdue before soon, deposited before pending, more days late first
reset role;
delete from public.orders where order_code in ('CD-16', 'DONE', 'ARR', 'CAN');
insert into public.orders(workspace_id, order_code, customer_token, ordered_at, lead_days, status) values
  ('11111111-0000-0000-0000-000000000001', 'P-LATE5', 't1', '2026-12-10', 5, 'pending'),      -- due 15/12, 11 days late on 26/12... see below
  ('11111111-0000-0000-0000-000000000001', 'D-LATE2', 't2', '2026-12-10', 14, 'deposited'),   -- due 24/12: 2 late
  ('11111111-0000-0000-0000-000000000001', 'D-LATE4', 't3', '2026-12-10', 12, 'deposited'),   -- due 22/12: 4 late
  ('11111111-0000-0000-0000-000000000001', 'P-LATE2', 't4', '2026-12-10', 14, 'pending'),     -- due 24/12: 2 late
  ('11111111-0000-0000-0000-000000000001', 'D-SOON0', 't5', '2026-12-10', 16, 'deposited'),   -- due 26/12: 0 left
  ('11111111-0000-0000-0000-000000000001', 'D-SOON2', 't6', '2026-12-10', 18, 'deposited'),   -- due 28/12: 2 left
  ('11111111-0000-0000-0000-000000000001', 'P-SOON1', 't7', '2026-12-10', 17, 'pending'),     -- due 27/12: 1 left
  ('11111111-0000-0000-0000-000000000001', 'FAR', 't8', '2026-12-10', 30, 'deposited');       -- due 09/01: not yet
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
begin
  -- overdue: deposited first (4 late, then 2 late), then pending (11 late, then 2 late); then soon: deposited (0, 2 left), pending
  assert pg_temp.codes('2026-12-26') = 'D-LATE4,D-LATE2,P-LATE5,P-LATE2,D-SOON0,D-SOON2,P-SOON1',
    'list order was: ' || pg_temp.codes('2026-12-26');
end $$;

-- 7. editing: lead_days / ordered_at stay editable after a payment, absent keys keep, null clears
reset role;
insert into public.order_payments(order_id, kind, amount)
  select id, 'deposit', 1000 from public.orders where order_code = 'D-LATE4';
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare o public.orders; r jsonb; act jsonb;
begin
  select * into o from public.orders where order_code = 'D-LATE4';
  r := public.save_order('11111111-0000-0000-0000-000000000001',
    jsonb_build_object('id', o.id, 'lead_days', 20), o.version);
  assert (r->>'lead_days')::int = 20 and r->>'due_date' = '2026-12-30' and (r->>'version')::int = o.version + 1, 'lead_days edited after payment';
  assert r->>'ordered_at' = '2026-12-10', 'ordered_at kept when the key is absent';
  act := (select detail from public.order_activity where order_id = o.id order by id desc limit 1);
  assert act->'changed' ? 'lead_days' and not (act->'changed' ? 'due_date'), 'activity lists lead_days but not the generated due_date: ' || act::text;
  r := public.save_order('11111111-0000-0000-0000-000000000001',
    jsonb_build_object('id', o.id, 'ordered_at', '2026-12-12', 'notes', 'x'), o.version + 1);
  assert r->>'due_date' = '2027-01-01', 'ordered_at edited, due date follows: ' || (r->>'due_date');
  r := public.save_order('11111111-0000-0000-0000-000000000001',
    jsonb_build_object('id', o.id, 'lead_days', null), o.version + 2);
  assert r->'lead_days' = 'null'::jsonb and r->'due_date' = 'null'::jsonb, 'null lead_days clears the deadline';
  assert pg_temp.codes('2026-12-26') not like '%D-LATE4%', 'order without a deadline leaves the list';
  -- validation also applies on edit; the old version check still works
  assert pg_temp.errm(format($f$select public.save_order('11111111-0000-0000-0000-000000000001', '{"id":"%s","lead_days":0}', %s)$f$, o.id, o.version + 3))
         = 'INVALID_LEAD_DAYS', 'edit validates lead_days';
  assert pg_temp.errm(format($f$select public.save_order('11111111-0000-0000-0000-000000000001', '{"id":"%s","lead_days":5}', %s)$f$, o.id, o.version))
         = 'VERSION_CONFLICT', 'stale version still refused';
  -- the money freeze is unchanged: sale_price differs after a payment
  assert pg_temp.errm(format($f$select public.save_order('11111111-0000-0000-0000-000000000001', '{"id":"%s","sale_price":777}', %s)$f$, o.id, o.version + 3))
         = 'ORDER_LOCKED', 'money terms still frozen after a payment';
end $$;
reset role;
update public.orders set status = 'cancelled' where order_code = 'P-LATE2';
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare o public.orders;
begin
  select * into o from public.orders where order_code = 'P-LATE2';
  assert pg_temp.errm(format($f$select public.save_order('11111111-0000-0000-0000-000000000001', '{"id":"%s","lead_days":9}', %s)$f$, o.id, o.version))
         = 'INVALID_STATE', 'a cancelled order cannot get a new deadline';
end $$;

-- 8. who can read the list
reset role;
insert into public.orders(workspace_id, order_code, customer_token, ordered_at, lead_days, status) values
  ('22222222-0000-0000-0000-000000000002', 'W2-LATE', 'w2t1', '2026-12-01', 5, 'deposited');
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
declare r jsonb;
begin
  r := public.orders_to_check('22222222-0000-0000-0000-000000000002', '2026-12-26');
  assert jsonb_array_length(r->'items') = 1 and r->'items'->0->>'order_code' = 'W2-LATE', 'shop 2 owner sees only shop 2 orders';
  assert pg_temp.errm($q$select public.orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')$q$) = 'FORBIDDEN', 'shop 2 owner cannot read shop 1';
end $$;
set local request.jwt.claim.sub = 'dddddddd-0000-0000-0000-00000000000d';
do $$
begin
  assert pg_temp.errm($q$select public.orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')$q$) = 'FORBIDDEN', 'an editor cannot read the list';
  assert pg_temp.errm($q$select public.orders_to_check(null, '2026-12-26')$q$) = 'FORBIDDEN', 'null shop refused';
end $$;
reset role;
set local role anon;
do $$
begin
  assert pg_temp.errm($q$select public.orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')$q$) like 'permission denied%', 'anon denied';
end $$;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
begin
  assert pg_temp.errm($q$select public._orders_to_check('11111111-0000-0000-0000-000000000001', '2026-12-26')$q$) like 'permission denied%', 'internal list is not callable by users';
  assert pg_temp.errm($q$select public._today_vn()$q$) like 'permission denied%', 'helper is not callable by users';
end $$;
reset role;

rollback;
