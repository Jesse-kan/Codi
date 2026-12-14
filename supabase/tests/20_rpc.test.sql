-- Task 4: owner write RPCs (version check, activity log, business rules).
-- Everything runs as `authenticated` / `anon` (never superuser) so a missing GRANT or a
-- FORCE-RLS failure inside a SECURITY DEFINER function would show up here.
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@shop1.test'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@shop1.test'),
  ('cccccccc-0000-0000-0000-00000000000c', 'c@shop2.test'),
  ('dddddddd-0000-0000-0000-00000000000d', 'd-editor@shop1.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'editor'),
  ('22222222-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-00000000000c', 'owner');

-- test helpers (pg_temp): run a statement, return {m: message, d: detail} or null when it succeeded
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
create function pg_temp.nact(o uuid) returns bigint language sql as
  $$ select count(*) from public.order_activity where order_id = o $$;
create function pg_temp.ver(o uuid) returns int language sql as
  $$ select version from public.orders where id = o $$;
create function pg_temp.npay(o uuid) returns bigint language sql as
  $$ select count(*) from public.order_payments where order_id = o $$;
grant execute on function pg_temp.err(text), pg_temp.errm(text), pg_temp.nact(uuid), pg_temp.ver(uuid), pg_temp.npay(uuid) to public;

-- 0. structure: SECURITY DEFINER, empty search_path, EXECUTE only for authenticated
do $$
declare f text;
begin
  foreach f in array array[
    'save_order(uuid,jsonb,integer)', 'confirm_deposit(uuid,bigint,integer)', 'set_step(uuid,integer,bigint,integer)',
    'confirm_settlement(uuid,bigint,integer)', 'complete_order(uuid,integer)', 'cancel_order(uuid,integer)',
    'rotate_customer_link(uuid,integer)', 'dismiss_report(uuid)', 'save_settings(uuid,jsonb)',
    'set_fx_override(uuid,text,numeric)', 'import_legacy_orders(uuid,jsonb)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || f)::regprocedure), f || ' must be SECURITY DEFINER';
    assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = ('public.' || f)::regprocedure),
      f || ' must pin search_path to empty';
    assert has_function_privilege('authenticated', 'public.' || f, 'execute'), f || ': authenticated cannot execute';
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), f || ': anon can execute';
    assert not has_function_privilege('public', 'public.' || f, 'execute'), f || ': public can execute';
  end loop;
end $$;

-- anon cannot call any RPC at all (permission denied, before any logic runs)
set local role anon;
do $$
declare q text;
begin
  foreach q in array array[
    $q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"X"}', null)$q$,
    $q$select public.confirm_deposit(gen_random_uuid(), 1, 1)$q$,
    $q$select public.set_step(gen_random_uuid(), 1, null, 1)$q$,
    $q$select public.confirm_settlement(gen_random_uuid(), 1, 1)$q$,
    $q$select public.complete_order(gen_random_uuid(), 1)$q$,
    $q$select public.cancel_order(gen_random_uuid(), 1)$q$,
    $q$select public.rotate_customer_link(gen_random_uuid(), 1)$q$,
    $q$select public.dismiss_report(gen_random_uuid())$q$,
    $q$select public.save_settings('11111111-0000-0000-0000-000000000001', '{}')$q$,
    $q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'USD', 1)$q$,
    $q$select public.import_legacy_orders('11111111-0000-0000-0000-000000000001', '[]')$q$] loop
    assert pg_temp.errm(q) like 'permission denied%', 'anon must be denied: ' || q;
  end loop;
end $$;
reset role;

-- 1. owner A: create
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';

do $$
declare r jsonb; o uuid;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object(
    'order_code', 'CD100', 'customer_name', 'Khach A', 'customer_phone', '0900000000',
    'currency', 'USD', 'exchange_rate', 25000, 'sale_price', 1230000, 'profit', 200000,
    'deposit_pct', 50,
    'items', jsonb_build_array(
      jsonb_build_object('name', 'Ao', 'variant', 'M', 'qty', 2, 'unit_price', 10, 'subtotal_vnd', 800000),
      jsonb_build_object('name', 'Quan', 'qty', 1, 'unit_price', 5, 'subtotal_vnd', 430000)),
    'tracking', jsonb_build_array(jsonb_build_object('leg', 'cn', 'code', 'SF123'))), null);
  o := (r->>'id')::uuid;
  perform set_config('t.o1', o::text, true);
  assert (r->>'version')::int = 1, 'created version 1';
  assert r->>'customer_token' ~ '^[A-Za-z0-9_-]{43}$', 'token is 43 chars base64url: ' || (r->>'customer_token');
  assert r->>'status' = 'pending' and (r->>'rate_locked')::boolean = false, 'created pending, unlocked';
  assert (r->>'updated_by')::uuid = 'aaaaaaaa-0000-0000-0000-00000000000a', 'updated_by = caller';
  assert r->>'workspace_id' = '11111111-0000-0000-0000-000000000001', 'workspace id';
  assert r ?& array['id','order_code','sale_price','items','tracking','payments','open_reports','last_activity','customer_token','version'],
    'returned jsonb shape';
  assert jsonb_array_length(r->'items') = 2 and jsonb_array_length(r->'tracking') = 1
     and jsonb_array_length(r->'payments') = 0 and jsonb_array_length(r->'open_reports') = 0, 'child arrays';
  assert r->'items'->0->>'name' = 'Ao' and r->'items'->1->>'name' = 'Quan', 'items in position order';
  assert pg_temp.nact(o) = 1 and r->'last_activity'->>'action' = 'created', 'one created activity';
  assert (select actor = 'aaaaaaaa-0000-0000-0000-00000000000a' and actor_label = 'a@shop1.test'
          from public.order_activity where order_id = o), 'activity actor and label';
  assert (select count(*) from public.order_items where order_id = o) = 2, 'items stored';
  -- token has >= 256 bits: two orders never share a token
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"CD101","sale_price":1000}', null);
  assert r->>'customer_token' <> (select customer_token from public.orders where id = o), 'distinct tokens';
  assert (r->>'deposit_pct')::int = 50, 'deposit_pct defaults to 50';
  -- validation
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"CD100","sale_price":5}', null)$q$)
         = 'DUPLICATE_ORDER_CODE', 'duplicate order code on create';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N1","sale_price":-5}', null)$q$)
         = 'INVALID_AMOUNT', 'negative sale price';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N2","sale_price":5,"vn_ship":-1}', null)$q$)
         = 'INVALID_AMOUNT', 'negative vn_ship';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N3","sale_price":5,"deposit_pct":49}', null)$q$)
         = 'INVALID_DEPOSIT_PCT', 'deposit pct 49';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N4","sale_price":5,"deposit_pct":101}', null)$q$)
         = 'INVALID_DEPOSIT_PCT', 'deposit pct 101';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N5","sale_price":5,"items":[{"name":"x","qty":0}]}', null)$q$)
         = 'INVALID_AMOUNT', 'qty 0';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"","sale_price":5}', null)$q$)
         = 'ORDER_CODE_REQUIRED', 'empty order code';
  assert pg_temp.errm($q$select public.save_order('22222222-0000-0000-0000-000000000002', '{"order_code":"Z","sale_price":5}', null)$q$)
         = 'FORBIDDEN', 'A cannot create in W2';
  assert (select count(*) from public.orders where order_code in ('N1','N2','N3','N4','N5','Z')) = 0, 'failed creates leave nothing';
end $$;

-- 2. deposit: floor, success, Review Focus 5, differing versions
reset role;
insert into public.payment_reports(order_id, kind, amount, status)
  select current_setting('t.o1')::uuid, 'deposit', 615000, 'open';
insert into public.payment_reports(order_id, kind, amount, status)
  select current_setting('t.o1')::uuid, 'settlement', 645000, 'open';
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';

do $$
declare o uuid := current_setting('t.o1')::uuid; r jsonb; e jsonb;
begin
  e := pg_temp.err(format('select public.confirm_deposit(%L, 600000, 1)', o));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR', 'below floor: ' || coalesce(e::text, 'no error');
  assert (e->>'d')::jsonb->>'shortBy' = '15000', 'shortBy detail: ' || (e->>'d');
  assert pg_temp.npay(o) = 0 and pg_temp.ver(o) = 1 and pg_temp.nact(o) = 1, 'failed deposit changes nothing';
  -- amount sanity
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 0, 1)', o)) in ('INVALID_AMOUNT', 'DEPOSIT_BELOW_FLOOR'), 'zero amount';
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 1230001, 1)', o)) = 'INVALID_AMOUNT', 'amount above sale price';
  -- stale version first
  e := pg_temp.err(format('select public.confirm_deposit(%L, 615000, 7)', o));
  assert e->>'m' = 'VERSION_CONFLICT', 'stale version';
  assert (e->>'d')::jsonb->>'by' = 'a@shop1.test' and (e->>'d')::jsonb->>'at' is not null, 'conflict detail: ' || (e->>'d');

  r := public.confirm_deposit(o, 615000, 1);
  assert (r->>'version')::int = 2 and r->>'status' = 'deposited' and (r->>'rate_locked')::boolean, 'deposit confirmed';
  assert jsonb_array_length(r->'payments') = 1 and r->'payments'->0->>'kind' = 'deposit'
     and (r->'payments'->0->>'amount')::bigint = 615000, 'payment in result';
  assert r->'payments'->0->>'confirmed_by' = 'aaaaaaaa-0000-0000-0000-00000000000a', 'confirmed_by';
  assert pg_temp.nact(o) = 2 and r->'last_activity'->>'action' = 'deposit_confirmed', 'one more activity';
  assert (select status from public.payment_reports where order_id = o and kind = 'deposit') = 'confirmed', 'deposit report confirmed';
  assert jsonb_array_length(r->'open_reports') = 1 and r->'open_reports'->0->>'kind' = 'settlement', 'settlement report stays open';

  -- Review Focus 5: second confirm with the same expected_version
  e := pg_temp.err(format('select public.confirm_deposit(%L, 615000, 1)', o));
  assert e->>'m' = 'VERSION_CONFLICT', 'second confirm_deposit: ' || coalesce(e::text, 'no error');
  assert pg_temp.npay(o) = 1 and pg_temp.ver(o) = 2 and pg_temp.nact(o) = 2, 'still exactly one payment';
  -- different version, same kind: unique constraint (explicit error) keeps one payment
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 615000, 2)', o)) = 'DEPOSIT_EXISTS', 'deposit twice at current version';
  assert pg_temp.npay(o) = 1 and pg_temp.ver(o) = 2, 'no second payment';
end $$;

-- owner B hits the same order with the old version: conflict names A
set local request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-00000000000b';
do $$
declare o uuid := current_setting('t.o1')::uuid; e jsonb;
begin
  e := pg_temp.err(format('select public.confirm_deposit(%L, 615000, 1)', o));
  assert e->>'m' = 'VERSION_CONFLICT' and (e->>'d')::jsonb->>'by' = 'a@shop1.test', 'B sees conflict by A';
  assert pg_temp.npay(o) = 1, 'B created no payment';
end $$;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';

-- 3. floor boundary: odd total 1230001 -> 615001, integer math (no float)
do $$
declare r jsonb; o uuid; e jsonb;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"ODD","sale_price":1230001}', null);
  o := (r->>'id')::uuid;
  e := pg_temp.err(format('select public.confirm_deposit(%L, 615000, 1)', o));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '1', 'one dong short: ' || coalesce(e::text, 'no error');
  r := public.confirm_deposit(o, 615001, 1);
  assert r->>'status' = 'deposited', 'exact floor of odd total accepted';
  perform set_config('t.odd', o::text, true);
  -- very large odd total (beyond 2^53) must still be exact
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"BIG","sale_price":9007199254740993}', null);
  e := pg_temp.err(format('select public.confirm_deposit(%L, 4503599627370496, 1)', (r->>'id')::uuid));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '1', 'big odd boundary';
  r := public.confirm_deposit((r->>'id')::uuid, 4503599627370497, 1);
  assert (r->>'version')::int = 2, 'big odd floor accepted';
  -- 1 dong order: floor is 1
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"ONE","sale_price":1}', null);
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 0, 1)', (r->>'id')::uuid)) <> '', 'zero fails';
  r := public.confirm_deposit((r->>'id')::uuid, 1, 1);
  assert r->>'status' = 'deposited', 'floor of 1 is 1';
end $$;

-- 4. steps, settlement, completion, lock
do $$
declare o uuid := current_setting('t.o1')::uuid; r jsonb; e jsonb;
begin
  assert pg_temp.errm(format('select public.set_step(%L, 4, null, 2)', o)) = 'VN_SHIP_REQUIRED', 'step 4 needs vn_ship';
  assert pg_temp.errm(format('select public.set_step(%L, 5, 1, 2)', o)) = 'INVALID_STEP', 'step 5 invalid';
  assert pg_temp.errm(format('select public.set_step(%L, 4, -1, 2)', o)) = 'INVALID_AMOUNT', 'negative vn_ship';
  assert pg_temp.ver(o) = 2, 'failed steps change nothing';
  r := public.set_step(o, 2, null, 2);
  assert (r->>'tracking_step')::int = 2 and (r->>'version')::int = 3 and r->'last_activity'->>'action' = 'step_changed', 'step 2';
  r := public.set_step(o, 4, 30000, 3);
  assert (r->>'tracking_step')::int = 4 and (r->>'vn_ship')::bigint = 30000 and (r->>'version')::int = 4, 'step 4 with ship';
  assert pg_temp.nact(o) = 4, 'activity per mutation';

  assert pg_temp.errm(format('select public.complete_order(%L, 4)', o)) = 'NOT_FULLY_PAID', 'complete before settlement';
  assert pg_temp.errm(format('select public.confirm_settlement(%L, 0, 4)', o)) = 'INVALID_AMOUNT', 'settlement amount > 0';
  r := public.confirm_settlement(o, 645000, 4);   -- 1230000 - 615000 + 30000
  assert (r->>'version')::int = 5 and jsonb_array_length(r->'payments') = 2
     and r->'last_activity'->>'action' = 'settlement_confirmed', 'settlement confirmed';
  assert (select status from public.payment_reports where order_id = o and kind = 'settlement') = 'confirmed', 'settlement report confirmed';
  assert pg_temp.errm(format('select public.confirm_settlement(%L, 645000, 5)', o)) = 'SETTLEMENT_EXISTS', 'settlement twice';
  assert pg_temp.npay(o) = 2, 'two payments max';

  -- RATE_LOCKED: currency or rate change after the deposit
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'currency', 'EUR'), 5)$q$, o))
         = 'RATE_LOCKED', 'currency change locked';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'exchange_rate', 26000), 5)$q$, o))
         = 'RATE_LOCKED', 'rate change locked';
  -- other edits are fine; same currency/rate (even as 25000.0) is not a change
  r := public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object(
        'id', o, 'currency', 'USD', 'exchange_rate', 25000.0, 'notes', 'ghi chu',
        'items', jsonb_build_array(jsonb_build_object('name', 'Chi con mot', 'qty', 1, 'subtotal_vnd', 1230000))), 5);
  assert (r->>'version')::int = 6 and r->>'notes' = 'ghi chu' and r->>'order_code' = 'CD100'
     and (r->>'sale_price')::bigint = 1230000, 'edit keeps untouched fields';
  assert jsonb_array_length(r->'items') = 1 and (select count(*) from public.order_items where order_id = o) = 1, 'items replaced wholesale';
  assert jsonb_array_length(r->'tracking') = 1, 'tracking untouched when key absent';
  assert r->'last_activity'->>'action' = 'edited' and pg_temp.nact(o) = 6, 'edited activity';
  r := public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', o, 'tracking', '[]'::jsonb), 6);
  assert jsonb_array_length(r->'tracking') = 0, 'tracking replaced by empty list';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'order_code', 'CD101'), 7)$q$, o))
         = 'DUPLICATE_ORDER_CODE', 'edit into duplicate code';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'vn_ship', null), 7)$q$, o))
         = 'VN_SHIP_REQUIRED', 'cannot clear vn_ship at step 4';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L), 3)$q$, o))
         = 'VERSION_CONFLICT', 'stale edit';
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', gen_random_uuid()), 1)$q$)
         = 'NOT_FOUND', 'edit of a missing order by an owner of the workspace';

  r := public.complete_order(o, 7);
  assert r->>'status' = 'completed' and (r->>'version')::int = 8 and r->'last_activity'->>'action' = 'completed', 'completed';
  assert pg_temp.errm(format('select public.cancel_order(%L, 8)', o)) = 'INVALID_STATE', 'cannot cancel completed';
  assert pg_temp.errm(format('select public.set_step(%L, 1, null, 8)', o)) = 'INVALID_STATE', 'no step change after completion';
end $$;

-- settlement guards: no deposit / no vn_ship
do $$
declare r jsonb; o uuid; odd uuid := current_setting('t.odd')::uuid;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"NODEP","sale_price":1000}', null);
  o := (r->>'id')::uuid;
  assert pg_temp.errm(format('select public.confirm_settlement(%L, 500, 1)', o)) = 'DEPOSIT_REQUIRED', 'settlement needs deposit';
  assert pg_temp.errm(format('select public.complete_order(%L, 1)', o)) in ('INVALID_STATE', 'NOT_FULLY_PAID'), 'cannot complete pending';
  -- deposited but vn_ship still null
  assert pg_temp.errm(format('select public.confirm_settlement(%L, 500000, 2)', odd)) = 'VN_SHIP_REQUIRED', 'settlement needs vn_ship';
  -- step 4 with ship 0 is allowed; settlement = sale - deposit + 0
  r := public.set_step(odd, 4, 0, 2);
  assert (r->>'vn_ship')::bigint = 0 and (r->>'tracking_step')::int = 4, 'vn_ship 0 allowed';
  r := public.confirm_settlement(odd, 615000, 3);   -- 1230001 - 615001 + 0 = 615000
  r := public.complete_order(odd, 4);
  assert r->>'status' = 'completed', 'completed after settlement with ship 0';
  -- 100% deposit with ship 0 is fully paid without a settlement
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"FULL","sale_price":1000,"deposit_pct":100}', null);
  r := public.confirm_deposit((r->>'id')::uuid, 1000, 1);
  r := public.set_step((r->>'id')::uuid, 4, 0, 2);
  r := public.complete_order((r->>'id')::uuid, 3);
  assert r->>'status' = 'completed', 'fully paid by deposit';
end $$;

-- 5. cancel, rotate, dismiss
do $$
declare r jsonb; o uuid; old_tok text; rep uuid; e jsonb;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"CAN","sale_price":1000}', null);
  o := (r->>'id')::uuid; old_tok := r->>'customer_token';
  r := public.rotate_customer_link(o, 1);
  assert r->>'customer_token' <> old_tok and r->>'customer_token' ~ '^[A-Za-z0-9_-]{43}$', 'token rotated';
  assert (r->>'version')::int = 2 and r->'last_activity'->>'action' = 'link_rotated' and pg_temp.nact(o) = 2, 'rotate bumps and logs';
  assert not ((r->'last_activity')::text like '%' || old_tok || '%') and not ((r->'last_activity')::text like '%' || (r->>'customer_token') || '%'),
    'activity must not contain tokens';
  assert pg_temp.errm(format('select public.rotate_customer_link(%L, 1)', o)) = 'VERSION_CONFLICT', 'rotate stale';
  r := public.cancel_order(o, 2);
  assert r->>'status' = 'cancelled' and (r->>'version')::int = 3 and r->'last_activity'->>'action' = 'cancelled', 'cancelled';
  assert pg_temp.errm(format('select public.cancel_order(%L, 3)', o)) = 'INVALID_STATE', 'cancel twice';
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 500, 3)', o)) = 'INVALID_STATE', 'no deposit on cancelled';
  perform set_config('t.can', o::text, true);
end $$;
reset role;
insert into public.payment_reports(order_id, kind, amount, status)
  select current_setting('t.can')::uuid, 'deposit', 500, 'open';
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare o uuid := current_setting('t.can')::uuid; rep uuid; r jsonb;
begin
  select id into rep from public.payment_reports where order_id = o and status = 'open';
  r := public.dismiss_report(rep);
  assert (select status from public.payment_reports where id = rep) = 'dismissed', 'report dismissed';
  assert (r->>'version')::int = 4 and r->'last_activity'->>'action' = 'report_dismissed' and pg_temp.nact(o) = 4, 'dismiss bumps and logs';
  assert jsonb_array_length(r->'open_reports') = 0, 'no open reports left';
  assert pg_temp.errm(format('select public.dismiss_report(%L)', rep)) = 'REPORT_NOT_OPEN', 'dismiss twice';
  assert pg_temp.errm('select public.dismiss_report(gen_random_uuid())') = 'FORBIDDEN', 'missing report looks like FORBIDDEN';
  perform set_config('t.rep', rep::text, true);
end $$;

-- 6. invariant: every order has exactly version activity rows (one per mutation)
do $$
declare bad int;
begin
  select count(*) into bad from public.orders o where pg_temp.nact(o.id) <> o.version;
  assert bad = 0, 'activity count must equal version for every order, mismatches: ' || bad;
end $$;

-- 7. settings and fx overrides
do $$
declare r jsonb;
begin
  r := public.save_settings('11111111-0000-0000-0000-000000000001', '{"shop_name":"Shop Mot","bank_id":"970436","default_deposit_pct":70}');
  assert r->>'shop_name' = 'Shop Mot' and (r->>'default_deposit_pct')::int = 70, 'settings saved';
  r := public.save_settings('11111111-0000-0000-0000-000000000001', '{"bank_owner":"NGUYEN VAN A"}');
  assert r->>'shop_name' = 'Shop Mot' and r->>'bank_owner' = 'NGUYEN VAN A', 'absent keys keep value';
  assert pg_temp.errm($q$select public.save_settings('11111111-0000-0000-0000-000000000001', '{"default_deposit_pct":49}')$q$)
         in ('INVALID_DEPOSIT_PCT', 'new row for relation "shop_settings" violates check constraint "shop_settings_default_deposit_pct_check"'), 'pct 49 rejected';
  assert pg_temp.errm($q$select public.save_settings('11111111-0000-0000-0000-000000000001', '{"default_deposit_pct":101}')$q$) <> '', 'pct 101 rejected';
  assert (select default_deposit_pct from public.shop_settings where workspace_id = '11111111-0000-0000-0000-000000000001') = 70, 'unchanged after reject';
  -- a new order without deposit_pct now uses the shop default
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"DEF","sale_price":10}', null);
  assert (r->>'deposit_pct')::int = 70, 'shop default deposit pct used';

  r := public.set_fx_override('11111111-0000-0000-0000-000000000001', 'eur', 27000);
  assert (select vnd_per_unit from public.fx_overrides where workspace_id = '11111111-0000-0000-0000-000000000001' and code = 'EUR') = 27000, 'override set (code upper-cased)';
  perform public.set_fx_override('11111111-0000-0000-0000-000000000001', 'EUR', 27500);
  assert (select vnd_per_unit from public.fx_overrides where workspace_id = '11111111-0000-0000-0000-000000000001' and code = 'EUR') = 27500, 'override updated';
  assert (select updated_by from public.fx_overrides where workspace_id = '11111111-0000-0000-0000-000000000001' and code = 'EUR') = 'aaaaaaaa-0000-0000-0000-00000000000a', 'override updated_by';
  perform public.set_fx_override('11111111-0000-0000-0000-000000000001', 'EUR', null);
  assert not exists (select 1 from public.fx_overrides where code = 'EUR'), 'null deletes';
  assert pg_temp.errm($q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'EUR', 0)$q$) <> '', 'zero rate rejected';
end $$;

-- 8. import_legacy_orders
do $$
declare r jsonb; o uuid; payload jsonb;
begin
  payload := jsonb_build_array(
    jsonb_build_object('legacy_id', 'L-1', 'order_code', 'OLD1', 'status', 'pending', 'sale_price', 1000000,
      'items', jsonb_build_array(jsonb_build_object('name', 'Cu', 'qty', 1))),
    jsonb_build_object('legacy_id', 'L-2', 'order_code', 'OLD2', 'status', 'deposited', 'sale_price', 2000000,
      'deposit_amount', 1000000, 'currency', 'USD', 'exchange_rate', 25000));
  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', payload);
  assert (r->>'inserted')::int = 2 and (r->>'skipped')::int = 0, 'first import: ' || r::text;
  assert (select status from public.orders where legacy_id = 'L-1') = 'pending'
     and (select status from public.orders where legacy_id = 'L-2') = 'deposited', 'old status kept';
  o := (select id from public.orders where legacy_id = 'L-2');
  assert (select amount from public.order_payments where order_id = o and kind = 'deposit') = 1000000, 'deposit payment from depositAmount';
  assert (select confirmed_by from public.order_payments where order_id = o) = 'aaaaaaaa-0000-0000-0000-00000000000a', 'confirmed_by importer';
  assert (select rate_locked from public.orders where id = o) and not (select rate_locked from public.orders where legacy_id = 'L-1'), 'rate_locked only when deposit imported';
  assert (select count(*) from public.order_items where order_id = (select id from public.orders where legacy_id = 'L-1')) = 1, 'items imported';
  assert (select customer_token from public.orders where legacy_id = 'L-1') ~ '^[A-Za-z0-9_-]{43}$', 'token generated';
  assert pg_temp.nact(o) = 1 and (select version from public.orders where id = o) = 1, 'one activity, version 1';

  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', payload);
  assert (r->>'inserted')::int = 0 and (r->>'skipped')::int = 2, 'second import inserts nothing: ' || r::text;
  assert (select count(*) from public.orders where legacy_id in ('L-1', 'L-2')) = 2 and pg_temp.npay(o) = 1, 'no duplicates';

  -- duplicate order_code does not abort the rest; completed with settlement; camelCase aliases
  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('legacy_id', 'L-3', 'order_code', 'CD100', 'status', 'pending'),
    jsonb_build_object('legacy_id', 'L-4', 'order_code', 'OLD4', 'status', 'completed', 'sale_price', 3000000,
      'depositAmount', 1500000, 'settlement_amount', 1500000),
    jsonb_build_object('legacy_id', 'L-5', 'order_code', 'OLD5', 'status', 'completed', 'sale_price', 100, 'deposit_amount', 50),
    jsonb_build_object('order_code', 'OLD6'),
    jsonb_build_object('legacy_id', 'L-7'),
    jsonb_build_object('legacy_id', 'L-8', 'order_code', 'OLD8', 'status', 'weird')));
  assert (r->>'inserted')::int = 2 and (r->>'skipped')::int = 4, 'partial import: ' || r::text;
  assert jsonb_array_length(r->'skipped_reasons') = 4, 'one reason per skipped order';
  assert exists (select 1 from jsonb_array_elements(r->'skipped_reasons') x where x->>'legacy_id' = 'L-3' and x->>'reason' = 'DUPLICATE_ORDER_CODE'), 'dup reason';
  assert not exists (select 1 from public.orders where legacy_id in ('L-3', 'L-8')), 'skipped orders rolled back completely';
  o := (select id from public.orders where legacy_id = 'L-4');
  assert (select count(*) from public.order_payments where order_id = o) = 2
     and (select amount from public.order_payments where order_id = o and kind = 'settlement') = 1500000, 'settlement imported when present';
  o := (select id from public.orders where legacy_id = 'L-5');
  assert (select count(*) from public.order_payments where order_id = o) = 1, 'completed without settlement keeps deposit only';
  assert pg_temp.errm($q$select public.import_legacy_orders('22222222-0000-0000-0000-000000000002', '[]')$q$) = 'FORBIDDEN', 'A cannot import into W2';
  assert pg_temp.errm($q$select public.import_legacy_orders('11111111-0000-0000-0000-000000000001', '{"a":1}')$q$) = 'INVALID_PAYLOAD', 'not an array';
end $$;

-- 9. non-owners: C (owner of W2), D (editor of W1), no-uid, A against W2: FORBIDDEN on every RPC
reset role;
insert into public.payment_reports(order_id, kind, amount, status)
  select current_setting('t.o1')::uuid, 'settlement', 1, 'open'
  where not exists (select 1 from public.payment_reports where order_id = current_setting('t.o1')::uuid and status = 'open');
-- a W2 order owned by C for the cross-shop checks
insert into public.orders(id, workspace_id, order_code, sale_price, customer_token)
  values ('02000000-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000002', 'W2-1', 1000, 'tok-w2');
do $$
declare o uuid := current_setting('t.o1')::uuid; rep uuid;
begin
  select id into rep from public.payment_reports where order_id = o and status = 'open' limit 1;
  assert rep is not null, 'open report available for the FORBIDDEN test';
  perform set_config('t.rep2', rep::text, true);
end $$;
do $$
declare uid text; o uuid := current_setting('t.o1')::uuid; rep uuid := current_setting('t.rep2')::uuid; q text;
        ghost uuid := gen_random_uuid(); w2o uuid := '02000000-0000-0000-0000-000000000002';
        snap text; snap2 text; who text;
begin
  snap := (select string_agg(id::text || version::text, ',' order by id) from public.orders)
       || (select count(*)::text from public.order_activity) || (select count(*)::text from public.order_payments)
       || (select string_agg(status, ',' order by id) from public.payment_reports);
  foreach who in array array['cccccccc-0000-0000-0000-00000000000c', 'dddddddd-0000-0000-0000-00000000000d',
                             'ffffffff-0000-0000-0000-00000000000f', ''] loop
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', who, true);
    foreach q in array array[
      format($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"HACK","sale_price":1}', null)$q$),
      format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'notes', 'x'), 1)$q$, o),
      format('select public.confirm_deposit(%L, 999999, 1)', o),
      format('select public.confirm_deposit(%L, 999999, 1)', ghost),
      format('select public.set_step(%L, 4, 0, 1)', o),
      format('select public.set_step(%L, 4, 0, 1)', ghost),
      format('select public.confirm_settlement(%L, 1, 1)', o),
      format('select public.complete_order(%L, 1)', o),
      format('select public.cancel_order(%L, 1)', o),
      format('select public.cancel_order(%L, 1)', ghost),
      format('select public.rotate_customer_link(%L, 1)', o),
      format('select public.dismiss_report(%L)', rep),
      format('select public.dismiss_report(%L)', ghost),
      $q$select public.save_settings('11111111-0000-0000-0000-000000000001', '{"shop_name":"HACK"}')$q$,
      $q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'USD', 1)$q$,
      $q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'USD', null)$q$,
      $q$select public.import_legacy_orders('11111111-0000-0000-0000-000000000001', '[{"legacy_id":"H","order_code":"H"}]')$q$] loop
      assert pg_temp.errm(q) = 'FORBIDDEN', 'user ' || who || ' must get FORBIDDEN: ' || q || ' got ' || coalesce(pg_temp.errm(q), 'no error');
    end loop;
    execute 'reset role';
  end loop;
  assert snap = (select string_agg(id::text || version::text, ',' order by id) from public.orders)
       || (select count(*)::text from public.order_activity) || (select count(*)::text from public.order_payments)
       || (select string_agg(status, ',' order by id) from public.payment_reports),
    'forbidden calls changed nothing';
  assert (select shop_name from public.shop_settings where workspace_id = '11111111-0000-0000-0000-000000000001') = 'Shop Mot', 'settings untouched';
  -- A (owner of W1 only) against W2's order and workspace
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-00000000000a', true);
  assert pg_temp.errm(format('select public.confirm_deposit(%L, 500, 1)', w2o)) = 'FORBIDDEN', 'A on W2 order';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'notes', 'x'), 1)$q$, w2o)) = 'NOT_FOUND',
    'order of another workspace edited through own workspace id is not found';
  execute 'reset role';
  assert (select version from public.orders where id = w2o) = 1, 'W2 order untouched';
end $$;

-- C is a real owner of W2: can act on W2's order
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
declare r jsonb;
begin
  r := public.confirm_deposit('02000000-0000-0000-0000-000000000002', 500, 1);
  assert r->>'status' = 'deposited' and r->'last_activity'->>'actor_label' = 'c@shop2.test', 'owner of W2 can act on W2';
end $$;
reset role;

rollback;
