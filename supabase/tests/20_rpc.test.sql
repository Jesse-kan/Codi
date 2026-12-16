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
  assert pg_temp.errm($q$select public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"N3","sale_price":5,"deposit_pct":9}', null)$q$)
         = 'INVALID_DEPOSIT_PCT', 'deposit pct 9';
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
  e := pg_temp.err(format('select public.confirm_deposit(%L, 120000, 1)', o));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR', 'below floor: ' || coalesce(e::text, 'no error');
  assert (e->>'d')::jsonb->>'shortBy' = '3000', 'shortBy detail: ' || (e->>'d');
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

-- 3. floor boundary: total 1230001 -> ceil(10%) = 123001, exact integer math (no float)
do $$
declare r jsonb; o uuid; e jsonb;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"ODD","sale_price":1230001}', null);
  o := (r->>'id')::uuid;
  e := pg_temp.err(format('select public.confirm_deposit(%L, 123000, 1)', o));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '1' and (e->>'d')::jsonb->>'floor' = '123001', 'one dong short: ' || coalesce(e::text, 'no error');
  e := pg_temp.err(format('select public.confirm_deposit(%L, 1, 1)', o));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '123000', 'tiny deposit refused: ' || coalesce(e::text, 'no error');
  -- a 30% deposit (well under the old 50%) is now accepted on its own order
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"FLR","sale_price":1230001,"deposit_pct":10}', null);
  assert (r->>'deposit_pct')::int = 10, '10 percent accepted by save_order';
  r := public.confirm_deposit((r->>'id')::uuid, 123001, 1);
  assert r->>'status' = 'deposited', 'exact 10 percent floor accepted';
  -- the ODD order continues below with a 50% deposit, as before
  r := public.confirm_deposit(o, 615001, 1);
  assert r->>'status' = 'deposited', 'exact floor of odd total accepted';
  perform set_config('t.odd', o::text, true);
  -- very large odd total (beyond 2^53) must still be exact
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"BIG","sale_price":9007199254740993}', null);
  e := pg_temp.err(format('select public.confirm_deposit(%L, 900719925474099, 1)', (r->>'id')::uuid));
  assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '1', 'big odd boundary';
  r := public.confirm_deposit((r->>'id')::uuid, 900719925474100, 1);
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
        'id', o, 'currency', 'USD', 'exchange_rate', 25000.0, 'notes', 'ghi chu'), 5);
  assert (r->>'version')::int = 6 and r->>'notes' = 'ghi chu' and r->>'order_code' = 'CD100'
     and (r->>'sale_price')::bigint = 1230000, 'edit keeps untouched fields';
  assert jsonb_array_length(r->'items') = 2 and (select count(*) from public.order_items where order_id = o) = 2, 'items untouched when key absent';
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
  assert pg_temp.errm($q$select public.save_settings('11111111-0000-0000-0000-000000000001', '{"default_deposit_pct":9}')$q$)
         in ('INVALID_DEPOSIT_PCT', 'new row for relation "shop_settings" violates check constraint "shop_settings_default_deposit_pct_check"'), 'pct 9 rejected';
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

-- 8b. fix round 1: settlement due, edit guards, complete needs vn_ship
do $$
declare r jsonb; a uuid; b uuid; c uuid; e jsonb;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"SET1","sale_price":1000000}', null);
  a := (r->>'id')::uuid;
  r := public.confirm_deposit(a, 500000, 1);
  -- deposit-only order: sale_price / deposit_pct frozen, vn_ship and other fields still editable
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'sale_price', 900000), 2)$q$, a)) = 'ORDER_LOCKED', 'sale_price frozen after deposit';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'deposit_pct', 80), 2)$q$, a)) = 'ORDER_LOCKED', 'deposit_pct frozen after deposit';
  r := public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', a, 'sale_price', 1000000, 'deposit_pct', 70, 'vn_ship', 10000, 'customer_name', 'Moi'), 2);
  assert (r->>'version')::int = 3 and (r->>'vn_ship')::bigint = 10000, 'same money values and vn_ship edit allowed before settlement';
  r := public.set_step(a, 4, 20000, 3);
  -- due = 1000000 + 20000 - 500000 = 520000
  e := pg_temp.err(format('select public.confirm_settlement(%L, 519999, 4)', a));
  assert e->>'m' = 'SETTLEMENT_BELOW_DUE' and (e->>'d')::jsonb->>'shortBy' = '1', 'below due: ' || coalesce(e::text, 'no error');
  assert pg_temp.npay(a) = 1 and pg_temp.ver(a) = 4, 'refused settlement changes nothing';
  r := public.confirm_settlement(a, 520000, 4);
  assert jsonb_array_length(r->'payments') = 2, 'exact due accepted';
  -- after settlement vn_ship is frozen
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'vn_ship', 1), 5)$q$, a)) = 'ORDER_LOCKED', 'vn_ship frozen via save_order';
  assert pg_temp.errm(format('select public.set_step(%L, 4, 1, 5)', a)) = 'ORDER_LOCKED', 'vn_ship frozen via set_step';
  r := public.set_step(a, 3, 20000, 5);
  assert (r->>'tracking_step')::int = 3, 'same vn_ship in set_step is fine';
  r := public.set_step(a, 4, 20000, 6);
  r := public.complete_order(a, 7);
  assert r->>'status' = 'completed', 'completed';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'notes', 'x'), 8)$q$, a)) = 'INVALID_STATE', 'completed order not editable';
  assert pg_temp.errm(format($q$select public.save_order('11111111-0000-0000-0000-000000000001', jsonb_build_object('id', %L, 'notes', 'x'), 4)$q$, current_setting('t.can')::uuid)) = 'INVALID_STATE', 'cancelled order not editable';
  -- overpayment accepted
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"SET2","sale_price":1000}', null);
  b := (r->>'id')::uuid;
  r := public.confirm_deposit(b, 500, 1);
  r := public.set_step(b, 4, 0, 2);
  r := public.confirm_settlement(b, 700, 3);
  assert (r->'payments'->1->>'amount')::bigint = 700, 'overpay accepted';
  -- complete needs vn_ship even when fully paid by a 100% deposit
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"SET3","sale_price":1000,"deposit_pct":100}', null);
  c := (r->>'id')::uuid;
  r := public.confirm_deposit(c, 1000, 1);
  assert pg_temp.errm(format('select public.complete_order(%L, 2)', c)) = 'VN_SHIP_REQUIRED', 'complete without vn_ship';
  r := public.set_step(c, 4, 0, 2);
  assert (public.complete_order(c, 3))->>'status' = 'completed', 'complete after vn_ship 0';
end $$;

-- 8c. import rules and warnings
do $$
declare r jsonb; w jsonb;
begin
  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('legacy_id', 'W-1', 'order_code', 'WC1', 'status', 'deposited', 'sale_price', 1000),
    jsonb_build_object('legacy_id', 'W-2', 'order_code', 'WC2', 'status', 'deposited', 'sale_price', 1000, 'deposit_amount', 499),
    jsonb_build_object('legacy_id', 'W-3', 'order_code', 'WC3', 'status', 'deposited', 'sale_price', 1000, 'deposit_amount', 1001),
    jsonb_build_object('legacy_id', 'W-4', 'order_code', 'WC4', 'status', 'pending', 'sale_price', 1000, 'deposit_amount', 600),
    jsonb_build_object('legacy_id', 'W-5', 'order_code', 'WC5', 'status', 'pending', 'sale_price', 1000, 'tracking_step', 4),
    jsonb_build_object('legacy_id', 'W-6', 'order_code', 'WC6', 'status', 'completed', 'sale_price', 1000, 'deposit_amount', 1000, 'vn_ship', 0),
    jsonb_build_object('legacy_id', 'W-7', 'order_code', 'WC7', 'status', 'completed', 'sale_price', 1000, 'deposit_amount', 600),
    jsonb_build_object('legacy_id', 'W-8', 'order_code', 'WC8', 'status', 'completed', 'sale_price', 1000, 'deposit_amount', 1000, 'vn_ship', 5),
    jsonb_build_object('legacy_id', 'W-9', 'order_code', 'WC9', 'status', 'completed', 'sale_price', 1000, 'deposit_amount', 600, 'settlement_amount', 400),
    jsonb_build_object('legacy_id', 'W-10', 'order_code', 'WC10', 'status', 'deposited', 'sale_price', 1000, 'deposit_amount', 500)));
  assert (r->>'inserted')::int = 10 and (r->>'skipped')::int = 0, 'all kept: ' || r::text;
  w := r->'warnings';
  assert jsonb_array_length(w) = 7, 'warning count: ' || w::text;
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-1' and x->>'code' = 'NO_DEPOSIT_AMOUNT' and x->>'order_code' = 'WC1' and x->>'message' is not null);
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-2' and x->>'code' = 'DEPOSIT_OUT_OF_RANGE');
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-3' and x->>'code' = 'DEPOSIT_OUT_OF_RANGE');
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-4' and x->>'code' = 'DEPOSIT_IGNORED_PENDING');
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-5' and x->>'code' = 'VN_SHIP_DEFAULTED');
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-7' and x->>'code' = 'COMPLETED_DOWNGRADED');
  assert exists (select 1 from jsonb_array_elements(w) x where x->>'legacy_id' = 'W-8' and x->>'code' = 'COMPLETED_DOWNGRADED');
  assert (select count(*) from public.orders where legacy_id in ('W-1','W-2','W-3','W-4') and status = 'pending') = 4, 'rule-breaking deposits imported as pending';
  assert (select count(*) from public.order_payments p join public.orders o on o.id = p.order_id where o.legacy_id in ('W-1','W-2','W-3','W-4','W-5')) = 0, 'no payment for those';
  assert (select vn_ship from public.orders where legacy_id = 'W-5') = 0, 'vn_ship defaulted to 0';
  assert (select status from public.orders where legacy_id = 'W-6') = 'completed', 'full deposit with ship 0 stays completed';
  assert (select status from public.orders where legacy_id in ('W-7')) = 'deposited' and (select status from public.orders where legacy_id = 'W-8') = 'deposited', 'downgraded';
  assert (select count(*) from public.order_payments p join public.orders o on o.id = p.order_id where o.legacy_id = 'W-7') = 1, 'downgraded keeps deposit';
  assert (select status from public.orders where legacy_id = 'W-9') = 'completed'
     and (select count(*) from public.order_payments p join public.orders o on o.id = p.order_id where o.legacy_id = 'W-9') = 2, 'settlement kept';
  assert (select rate_locked from public.orders where legacy_id = 'W-10') and not (select rate_locked from public.orders where legacy_id = 'W-2'), 'rate_locked only with payment';
  assert not exists (select 1 from public.order_payments p join public.orders o on o.id = p.order_id
                     where o.legacy_id like 'W-%' and p.kind = 'deposit' and p.amount < (o.sale_price + 1) / 2), 'no payment below floor';
  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', '[{"legacy_id":"W-1","order_code":"WC1"},{"legacy_id":"W-2","order_code":"WC2"}]');
  assert (r->>'inserted')::int = 0 and (r->>'skipped')::int = 2 and jsonb_array_length(r->'warnings') = 0, 'idempotent';
  assert pg_temp.errm(format('select public.import_legacy_orders(%L, (select jsonb_agg(jsonb_build_object(%L, g::text, %L, g::text)) from generate_series(1,501) g))',
          '11111111-0000-0000-0000-000000000001', 'legacy_id', 'order_code')) = 'INVALID_PAYLOAD', '501 orders rejected';
  assert (select count(*) from public.orders where legacy_id ~ '^[0-9]+$') = 0, 'nothing imported from the rejected batch';
end $$;

-- 8d. workspace-level audit rows
do $$
declare n0 bigint; d jsonb;
begin
  n0 := (select count(*) from public.order_activity where order_id is null);
  perform public.save_settings('11111111-0000-0000-0000-000000000001', '{"bank_number":"0123456789012"}');
  assert (select count(*) from public.order_activity where order_id is null) = n0 + 1, 'exactly one settings row';
  select detail, actor_label into d from public.order_activity where order_id is null and action = 'settings_changed' order by id desc limit 1;
  assert d->'keys' ? 'bank_number', 'key name logged';
  assert not exists (select 1 from public.order_activity where detail::text like '%0123456789012%'), 'value never logged';
  assert (select actor_label from public.order_activity where order_id is null order by id desc limit 1) = 'a@shop1.test', 'actor label';
  perform public.save_settings('11111111-0000-0000-0000-000000000001', '{"bank_number":"0123456789012"}');
  assert (select count(*) from public.order_activity where order_id is null) = n0 + 1, 'unchanged save logs nothing';
  n0 := (select count(*) from public.order_activity where action = 'fx_override_changed');
  perform public.set_fx_override('11111111-0000-0000-0000-000000000001', 'JPY', 170);
  perform public.set_fx_override('11111111-0000-0000-0000-000000000001', 'JPY', null);
  assert (select count(*) from public.order_activity where order_id is null and action = 'fx_override_changed') = n0 + 2, 'fx rows';
  assert not exists (select 1 from public.order_activity where action = 'fx_override_changed' and detail::text like '%170%'), 'fx value not logged';
  assert pg_temp.errm($q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'USD', -1)$q$) = 'INVALID_AMOUNT', 'negative rate';
  assert pg_temp.errm($q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'US', 1)$q$) = 'INVALID_PAYLOAD', 'bad code';
  assert pg_temp.errm($q$select public.set_fx_override('11111111-0000-0000-0000-000000000001', 'US1', null)$q$) = 'INVALID_PAYLOAD', 'bad code on delete';
  assert (select count(*) from public.orders o where pg_temp.nact(o.id) <> o.version) = 0, 'invariant still holds for orders';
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

-- 9. import_legacy_orders created_at (migration 260): valid past timestamp kept; missing, garbage, future, too old -> now()
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb;
begin
  r := public.import_legacy_orders('11111111-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('legacy_id', 'CA-1', 'order_code', 'CA1', 'created_at', '2026-01-02T03:04:05Z'),
    jsonb_build_object('legacy_id', 'CA-2', 'order_code', 'CA2'),
    jsonb_build_object('legacy_id', 'CA-3', 'order_code', 'CA3', 'created_at', 'not a date'),
    jsonb_build_object('legacy_id', 'CA-4', 'order_code', 'CA4', 'created_at', '2999-01-01T00:00:00Z'),
    jsonb_build_object('legacy_id', 'CA-5', 'order_code', 'CA5', 'created_at', '1970-01-01T00:00:00Z'),
    jsonb_build_object('legacy_id', 'CA-6', 'order_code', 'CA6', 'created_at', 12345)));
  assert (r->>'inserted')::int = 6, 'all inserted: ' || r::text;
  assert (select created_at from public.orders where legacy_id = 'CA-1') = timestamptz '2026-01-02 03:04:05+00', 'valid created_at kept';
  assert (select count(*) from public.orders where legacy_id in ('CA-2', 'CA-3', 'CA-4', 'CA-5', 'CA-6') and created_at > now() - interval '1 hour' and created_at <= clock_timestamp()) = 5, 'invalid/missing -> now()';
end $$;
-- same security posture as before: owner only, authenticated only
do $$
begin
  assert pg_temp.errm($q$select public.import_legacy_orders('22222222-0000-0000-0000-000000000002', '[{"legacy_id":"Z","order_code":"Z","created_at":"2026-01-01T00:00:00Z"}]')$q$) = 'FORBIDDEN', 'non-owner of W2 still forbidden';
end $$;
reset role;
do $$
declare p pg_proc;
begin
  select * into p from pg_proc where oid = 'public.import_legacy_orders(uuid,jsonb)'::regprocedure;
  assert p.prosecdef and p.proconfig @> array['search_path=""'], 'security definer with empty search_path';
  assert not has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('authenticated', p.oid, 'execute'), 'authenticated only';
end $$;

-- 9. fix wave (migration 400): items frozen after payment, cancel dismisses reports, customer choose clears updated_by
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb; a uuid; b uuid; c uuid; W text := '11111111-0000-0000-0000-000000000001';
begin
  r := public.save_order(W::uuid, '{"order_code":"FRZ1","sale_price":1000000,"profit":100,"items":[{"name":"x","qty":1,"unit_price":1,"subtotal_vnd":1000000}]}', null);
  a := (r->>'id')::uuid;
  -- before any payment items may be replaced
  r := public.save_order(W::uuid, jsonb_build_object('id', a, 'items', '[{"name":"y","qty":1,"unit_price":1,"subtotal_vnd":1000000}]'::jsonb), 1);
  r := public.confirm_deposit(a, 500000, 2);
  assert pg_temp.errm(format($q$select public.save_order(%L, jsonb_build_object('id', %L, 'items', '[]'::jsonb), 3)$q$, W, a)) = 'ORDER_LOCKED', 'items frozen after deposit';
  assert pg_temp.errm(format($q$select public.save_order(%L, jsonb_build_object('id', %L, 'profit', 5), 3)$q$, W, a)) = 'ORDER_LOCKED', 'profit frozen after deposit';
  assert pg_temp.ver(a) = 3, 'refused saves change nothing';
  r := public.save_order(W::uuid, jsonb_build_object('id', a, 'customer_name', 'Nam', 'tracking', '[{"leg":"cn","code":"T1"}]'::jsonb), 3);
  assert (r->>'version')::int = 4 and r->>'customer_name' = 'Nam', 'name/tracking edit allowed after deposit';
  r := public.save_order(W::uuid, jsonb_build_object('id', a, 'sale_price', 1000000, 'profit', 100, 'deposit_pct', (select deposit_pct from public.orders where id = a)), 4);
  assert (r->>'version')::int = 5, 'identical money values allowed after deposit';

  -- cancel leaves no open reports
  r := public.save_order(W::uuid, '{"order_code":"FRZ2","sale_price":1000}', null);
  b := (r->>'id')::uuid;
  perform set_config('t.frz2', b::text, true);
end $$;
reset role;
insert into public.payment_reports(order_id, kind, amount, status)
  select current_setting('t.frz2')::uuid, 'deposit', 500, 'open';
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare b uuid := current_setting('t.frz2')::uuid; r jsonb;
begin
  r := public.cancel_order(b, 1);
  assert r->>'status' = 'cancelled' and jsonb_array_length(r->'open_reports') = 0, 'cancel leaves no open reports';
  assert (select count(*) from public.payment_reports where order_id = b and status = 'open') = 0
     and (select count(*) from public.payment_reports where order_id = b and status = 'dismissed') = 1, 'report dismissed';
  assert (select count(*) from public.order_activity where order_id = b and action = 'report_dismissed') = 1, 'dismiss activity logged';
  assert (r->>'version')::int = 2, 'one version bump';
end $$;
reset role;

-- customer choose_deposit leaves updated_by null
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare r jsonb; c uuid;
begin
  r := public.save_order('11111111-0000-0000-0000-000000000001', '{"order_code":"FRZ3","sale_price":1000}', null);
  c := (r->>'id')::uuid;
  assert (select updated_by from public.orders where id = c) = 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner is updated_by after save';
  perform set_config('t.frz3', c::text, true);
end $$;
reset role;
set local role service_role;
do $$
declare c uuid := current_setting('t.frz3')::uuid; r jsonb;
begin
  r := public.customer_choose_deposit(c, 95);
  assert r->>'changed' = 'true' and (select updated_by from public.orders where id = c) is null, 'customer choose clears updated_by';
end $$;
reset role;
do $$
declare f text;
begin
  foreach f in array array['customer_choose_deposit(uuid,integer)'] loop
    assert has_function_privilege('service_role', 'public.' || f, 'execute') and not has_function_privilege('authenticated', 'public.' || f, 'execute')
       and not has_function_privilege('anon', 'public.' || f, 'execute'), f || ' grants unchanged';
  end loop;
  assert has_function_privilege('authenticated', 'public.cancel_order(uuid,integer)', 'execute')
     and not has_function_privilege('anon', 'public.cancel_order(uuid,integer)', 'execute')
     and not has_function_privilege('authenticated', 'public._replace_children(uuid,jsonb)', 'execute'), 'cancel/replace_children grants unchanged';
end $$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare W text := '11111111-0000-0000-0000-000000000001'; r jsonb;
begin
  assert pg_temp.errm(format($q$select public.save_order(%L, '{"order_code":"IMG1","items":[{"name":"x","image_path":"22222222-0000-0000-0000-000000000002/a.jpg"}]}', null)$q$, W)) = 'INVALID_IMAGE_PATH', 'foreign image path refused';
  r := public.save_order(W::uuid, '{"order_code":"IMG2","items":[{"name":"x","image_path":"11111111-0000-0000-0000-000000000001/a.jpg"},{"name":"y"}]}', null);
  assert jsonb_array_length(r->'items') = 2, 'own/null image paths accepted';
end $$;
reset role;

-- strict image paths (migration 410): traversal / malformed rejected, valid nested path accepted
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare W text := '11111111-0000-0000-0000-000000000001'; W2 text := '22222222-0000-0000-0000-000000000002'; r jsonb; bad text;
begin
  foreach bad in array array[W || '/../' || W2 || '/x.jpg', W || '/./x', W || '//x', W || '/', W, W || '/..', W || '/a/../b.jpg',
                             W || E'/a\\b.jpg', '../' || W || '/x.jpg', W || '/.hidden', W || E'/x.jpg\n'] loop
    assert pg_temp.errm(format($q$select public.save_order(%L, %L, null)$q$, W,
      jsonb_build_object('order_code', 'TRV' || md5(bad), 'items', jsonb_build_array(jsonb_build_object('name', 'x', 'image_path', bad)))::text)) = 'INVALID_IMAGE_PATH',
      'refused: ' || bad;
  end loop;
  r := public.save_order(W::uuid, jsonb_build_object('order_code', 'IMG3', 'items', jsonb_build_array(
         jsonb_build_object('name', 'x', 'image_path', W || '/sub/dir_1/a-b.v2.jpg'))), null);
  assert r->'items'->0->>'image_path' = W || '/sub/dir_1/a-b.v2.jpg', 'valid nested path accepted';
  -- import skips (does not crash) an order with a traversal path; the good one still imports
  r := public.import_legacy_orders(W::uuid, jsonb_build_array(
    jsonb_build_object('legacy_id', 'TRV-1', 'order_code', 'IMPTRV1', 'items', jsonb_build_array(jsonb_build_object('name', 'x', 'image_path', W || '/../' || W2 || '/x.jpg'))),
    jsonb_build_object('legacy_id', 'TRV-2', 'order_code', 'IMPTRV2', 'items', jsonb_build_array(jsonb_build_object('name', 'x', 'image_path', W || '/ok.jpg')))));
  assert (r->>'inserted')::int = 1 and jsonb_array_length(r->'skipped_reasons') = 1, 'import skips traversal order: ' || r::text;
  assert not exists (select 1 from public.orders where order_code = 'IMPTRV1'), 'traversal order not stored';
  assert exists (select 1 from public.orders where order_code = 'IMPTRV2'), 'good order stored';
end $$;
reset role;
do $$
begin
  assert not has_function_privilege('authenticated', 'public._replace_children(uuid,jsonb)', 'execute')
     and not has_function_privilege('anon', 'public._replace_children(uuid,jsonb)', 'execute')
     and not has_function_privilege('public', 'public._replace_children(uuid,jsonb)', 'execute'), '_replace_children grants unchanged after 410';
  assert (select prosecdef from pg_proc where oid = 'public._replace_children(uuid,jsonb)'::regprocedure), 'still security definer';
  assert (select proconfig from pg_proc where oid = 'public._replace_children(uuid,jsonb)'::regprocedure) ::text ilike '%search_path%', 'search_path pinned';
end $$;

rollback;
