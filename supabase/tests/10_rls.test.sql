-- Task 3: core tables, RLS, is_shop_owner, my_workspaces, member_label, LAST_OWNER guard.
-- Runs in one transaction and rolls back so later test files see a clean database.
begin;

-- Seed (as superuser; bypasses RLS)
insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@shop1.test'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@shop1.test'),
  ('cccccccc-0000-0000-0000-00000000000c', 'c@shop2.test'),
  ('dddddddd-0000-0000-0000-00000000000d', 'd-editor@shop1.test'),
  ('eeeeeeee-0000-0000-0000-00000000000e', 'e-viewer@shop1.test'),
  ('ffffffff-0000-0000-0000-00000000000f', 'f-nobody@else.test');
insert into public.studio_workspaces(id, name) values
  ('11111111-0000-0000-0000-000000000001', 'W1'),
  ('22222222-0000-0000-0000-000000000002', 'W2');
insert into public.studio_members(workspace_id, user_id, role) values
  ('11111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-00000000000b', 'owner'),
  ('11111111-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-00000000000d', 'editor'),
  ('11111111-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-00000000000e', 'viewer'),
  ('22222222-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-00000000000c', 'owner');
insert into public.shop_settings(workspace_id, shop_name) values
  ('11111111-0000-0000-0000-000000000001', 'Shop Mot');  -- W2 has no settings row
insert into public.fx_rates(code, vnd_per_unit) values ('USD', 25000);
insert into public.fx_overrides(workspace_id, code, vnd_per_unit) values
  ('11111111-0000-0000-0000-000000000001', 'USD', 25100),
  ('22222222-0000-0000-0000-000000000002', 'USD', 25200);
insert into public.orders(id, workspace_id, order_code, customer_name, sale_price, deposit_pct, status, tracking_step, customer_token, legacy_id) values
  ('01000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000001', 'CD001', 'Khach 1', 1000000, 50, 'pending', 0, 'tok-w1-order', 'L1'),
  ('02000000-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000002', 'CD001', 'Khach 2', 2000000, 50, 'pending', 0, 'tok-w2-order', 'L1');
insert into public.order_items(order_id, position, name, qty, subtotal_vnd) values
  ('01000000-0000-0000-0000-000000000001', 0, 'Ao W1', 1, 1000000),
  ('02000000-0000-0000-0000-000000000002', 0, 'Ao W2', 1, 2000000);
insert into public.order_tracking(order_id, leg, code) values
  ('01000000-0000-0000-0000-000000000001', 'cn', 'SF1'),
  ('02000000-0000-0000-0000-000000000002', 'cn', 'SF2');
insert into public.order_payments(order_id, kind, amount) values
  ('01000000-0000-0000-0000-000000000001', 'deposit', 500000),
  ('02000000-0000-0000-0000-000000000002', 'deposit', 1000000);
insert into public.payment_reports(order_id, kind, amount, status) values
  ('01000000-0000-0000-0000-000000000001', 'settlement', 500000, 'open'),
  ('02000000-0000-0000-0000-000000000002', 'settlement', 1000000, 'open');
insert into public.order_activity(workspace_id, order_id, action) values
  ('11111111-0000-0000-0000-000000000001', '01000000-0000-0000-0000-000000000001', 'created'),
  ('22222222-0000-0000-0000-000000000002', '02000000-0000-0000-0000-000000000002', 'created');

-- Helper (test-only, in pg_temp): count rows of a table visible to the current role,
-- returning -1 if the role is denied. Never returns rows to the caller.
create function pg_temp.visible(t text, ws uuid) returns int language plpgsql as $$
declare n int; col text;
begin
  col := case t when 'order_items' then 'order_id' when 'order_tracking' then 'order_id'
                when 'order_payments' then 'order_id' when 'payment_reports' then 'order_id'
                else 'workspace_id' end;
  if col = 'order_id' then
    execute format('select count(*) from public.%I x join public.orders o on o.id = x.order_id where o.workspace_id = $1', t) into n using ws;
  else
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using ws;
  end if;
  return n;
exception when insufficient_privilege then return -1;
end $$;
grant execute on function pg_temp.visible(text, uuid) to public;

-- 0. structure: RLS enabled AND forced on all 9 tables; no anon/public privileges
do $$
declare t text;
begin
  foreach t in array array['shop_settings','fx_rates','fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    assert (select relrowsecurity and relforcerowsecurity from pg_class where oid = ('public.'||t)::regclass),
      t || ': RLS not enabled+forced';
    assert not has_table_privilege('anon', 'public.'||t, 'select'), t || ': anon has select';
    assert not has_table_privilege('authenticated', 'public.'||t, 'insert'), t || ': authenticated has insert';
    assert not has_table_privilege('authenticated', 'public.'||t, 'update'), t || ': authenticated has update';
    assert not has_table_privilege('authenticated', 'public.'||t, 'delete'), t || ': authenticated has delete';
    assert has_table_privilege('authenticated', 'public.'||t, 'select'), t || ': authenticated lacks select';
  end loop;
  assert has_function_privilege('authenticated', 'public.is_shop_owner(uuid)', 'execute');
  assert not has_function_privilege('anon', 'public.is_shop_owner(uuid)', 'execute');
  assert not has_function_privilege('anon', 'public.my_workspaces()', 'execute');
  assert not has_function_privilege('anon', 'public.member_label(uuid)', 'execute');
  assert not has_function_privilege('public', 'public.member_label(uuid)', 'execute');
end $$;

-- 1. As A (owner of W1): sees W1 order only, in every table; nothing of W2
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-00000000000a';
do $$
declare t text;
begin
  assert (select count(*) from public.orders) = 1, 'A should see exactly 1 order';
  assert (select order_code from public.orders) = 'CD001' and
         (select workspace_id from public.orders) = '11111111-0000-0000-0000-000000000001', 'A sees W1 order';
  foreach t in array array['shop_settings','fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    assert pg_temp.visible(t, '22222222-0000-0000-0000-000000000002') = 0, 'A must not see W2 rows in ' || t;
  end loop;
  foreach t in array array['fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    assert pg_temp.visible(t, '11111111-0000-0000-0000-000000000001') = 1, 'A should see 1 W1 row in ' || t;
  end loop;
  assert pg_temp.visible('shop_settings', '11111111-0000-0000-0000-000000000001') = 1, 'A sees W1 shop_settings';
  assert (select count(*) from public.fx_rates) = 1, 'authenticated reads fx_rates';
  assert public.is_shop_owner('11111111-0000-0000-0000-000000000001') = true, 'A owns W1';
  assert public.is_shop_owner('22222222-0000-0000-0000-000000000002') = false, 'A does not own W2';
end $$;

-- A cannot write
do $$
begin
  begin
    insert into public.orders(workspace_id, order_code, customer_token) values ('11111111-0000-0000-0000-000000000001', 'X1', 'tok-x');
    assert false, 'insert into orders should have failed';
  exception when insufficient_privilege then null; end;
  begin
    update public.orders set customer_name = 'hack';
    assert false, 'update orders should have failed';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.orders;
    assert false, 'delete orders should have failed';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.fx_rates(code, vnd_per_unit) values ('EUR', 1);
    assert false, 'authenticated write fx_rates should have failed';
  exception when insufficient_privilege then null; end;
  begin
    update public.fx_rates set vnd_per_unit = 1;
    assert false, 'authenticated update fx_rates should have failed';
  exception when insufficient_privilege then null; end;
end $$;

-- my_workspaces for A: exactly W1 with its name
do $$
begin
  assert (select count(*) from public.my_workspaces()) = 1, 'A my_workspaces count';
  assert (select workspace_id from public.my_workspaces()) = '11111111-0000-0000-0000-000000000001', 'A my_workspaces id';
  assert (select shop_name from public.my_workspaces()) = 'Shop Mot', 'A my_workspaces name';
  -- member_label: co-owner and editor of own workspace resolve, other shop does not leak
  assert public.member_label('bbbbbbbb-0000-0000-0000-00000000000b') = 'b@shop1.test', 'label of co-owner';
  assert public.member_label('dddddddd-0000-0000-0000-00000000000d') = 'd-editor@shop1.test', 'label of editor';
  assert public.member_label('cccccccc-0000-0000-0000-00000000000c') is null, 'must not leak W2 owner email';
  assert public.member_label('ffffffff-0000-0000-0000-00000000000f') is null, 'must not leak non-member email';
end $$;
reset role;

-- 2. As C (owner of W2): sees only W2; nothing of W1 in any table
set local role authenticated;
set local request.jwt.claim.sub = 'cccccccc-0000-0000-0000-00000000000c';
do $$
declare t text;
begin
  foreach t in array array['shop_settings','fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    assert pg_temp.visible(t, '11111111-0000-0000-0000-000000000001') = 0, 'C must not see W1 rows in ' || t;
  end loop;
  assert (select count(*) from public.orders) = 1, 'C sees 1 order';
  assert (select count(*) from public.my_workspaces()) = 1, 'C my_workspaces count';
  assert (select workspace_id from public.my_workspaces()) = '22222222-0000-0000-0000-000000000002', 'C my_workspaces id';
  assert (select shop_name from public.my_workspaces()) is null, 'C shop_name null without settings';
  assert public.member_label('aaaaaaaa-0000-0000-0000-00000000000a') is null, 'C must not see A email';
end $$;
reset role;

-- 3. Editor D and viewer E of W1 (non-owners): nothing from any table; no workspaces
set local role authenticated;
set local request.jwt.claim.sub = 'dddddddd-0000-0000-0000-00000000000d';
do $$
declare t text;
begin
  assert (select count(*) from public.orders) = 0, 'editor sees no orders';
  foreach t in array array['shop_settings','fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    assert pg_temp.visible(t, '11111111-0000-0000-0000-000000000001') = 0, 'editor must not see ' || t;
  end loop;
  assert public.is_shop_owner('11111111-0000-0000-0000-000000000001') = false, 'editor is not owner';
  assert (select count(*) from public.my_workspaces()) = 0, 'editor my_workspaces empty';
  assert public.member_label('aaaaaaaa-0000-0000-0000-00000000000a') is null, 'editor cannot read emails';
end $$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'eeeeeeee-0000-0000-0000-00000000000e';
do $$
begin
  assert (select count(*) from public.orders) = 0, 'viewer sees no orders';
  assert (select count(*) from public.order_items) = 0, 'viewer sees no items';
  assert (select count(*) from public.my_workspaces()) = 0, 'viewer my_workspaces empty';
end $$;
reset role;

-- 4. anon: nothing, errors acceptable
set local role anon;
reset request.jwt.claim.sub;
do $$
declare t text; n int;
begin
  foreach t in array array['shop_settings','fx_rates','fx_overrides','orders','order_items','order_tracking','order_payments','payment_reports','order_activity'] loop
    begin
      execute format('select count(*) from public.%I', t) into n;
      assert n = 0, 'anon got rows from ' || t;
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    perform 1 from public.my_workspaces();
    assert (select count(*) from public.my_workspaces()) = 0, 'anon my_workspaces must be empty';
  exception when insufficient_privilege then null; end;
  begin
    assert public.is_shop_owner('11111111-0000-0000-0000-000000000001') is not true, 'anon is_shop_owner true';
  exception when insufficient_privilege then null; end;
  begin
    assert public.member_label('aaaaaaaa-0000-0000-0000-00000000000a') is null, 'anon got email';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 5. Schema constraints
do $$
begin
  begin  -- deposit floor
    insert into public.orders(workspace_id, order_code, customer_token, deposit_pct) values ('11111111-0000-0000-0000-000000000001','Z1','tz1',49);
    assert false, 'deposit_pct 49 accepted';
  exception when check_violation then null; end;
  begin  -- duplicate order code in same workspace
    insert into public.orders(workspace_id, order_code, customer_token) values ('11111111-0000-0000-0000-000000000001','CD001','tz2');
    assert false, 'duplicate order_code accepted';
  exception when unique_violation then null; end;
  begin  -- duplicate legacy id in same workspace
    insert into public.orders(workspace_id, order_code, customer_token, legacy_id) values ('11111111-0000-0000-0000-000000000001','Z3','tz3','L1');
    assert false, 'duplicate legacy_id accepted';
  exception when unique_violation then null; end;
  begin  -- duplicate token
    insert into public.orders(workspace_id, order_code, customer_token) values ('11111111-0000-0000-0000-000000000001','Z4','tok-w2-order');
    assert false, 'duplicate token accepted';
  exception when unique_violation then null; end;
  begin  -- token required
    insert into public.orders(workspace_id, order_code, customer_token) values ('11111111-0000-0000-0000-000000000001','Z5',null);
    assert false, 'null token accepted';
  exception when not_null_violation then null; end;
  begin  -- second open report same (order, kind)
    insert into public.payment_reports(order_id, kind, amount, status) values ('01000000-0000-0000-0000-000000000001','settlement',1,'open');
    assert false, 'second open report accepted';
  exception when unique_violation then null; end;
  -- closed reports may repeat
  insert into public.payment_reports(order_id, kind, amount, status) values ('01000000-0000-0000-0000-000000000001','settlement',1,'dismissed');
  insert into public.payment_reports(order_id, kind, amount, status) values ('01000000-0000-0000-0000-000000000001','settlement',1,'dismissed');
  begin  -- one payment per kind
    insert into public.order_payments(order_id, kind, amount) values ('01000000-0000-0000-0000-000000000001','deposit',1);
    assert false, 'second deposit accepted';
  exception when unique_violation then null; end;
  begin  -- positive amount
    insert into public.order_payments(order_id, kind, amount) values ('01000000-0000-0000-0000-000000000001','settlement',0);
    assert false, 'zero payment accepted';
  exception when check_violation then null; end;
  begin  -- bad status
    insert into public.orders(workspace_id, order_code, customer_token, status) values ('11111111-0000-0000-0000-000000000001','Z6','tz6','weird');
    assert false, 'bad status accepted';
  exception when check_violation then null; end;
  begin  -- shop_settings deposit range
    update public.shop_settings set default_deposit_pct = 10;
    assert false, 'default_deposit_pct 10 accepted';
  exception when check_violation then null; end;
  begin  -- fx override must be > 0
    insert into public.fx_overrides(workspace_id, code, vnd_per_unit) values ('11111111-0000-0000-0000-000000000001','EUR',0);
    assert false, 'zero override accepted';
  exception when check_violation then null; end;
end $$;

-- 6. LAST_OWNER guard
do $$
begin
  -- downgrade of one of two owners is fine, then deleting the other is blocked
  delete from public.studio_members where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'bbbbbbbb-0000-0000-0000-00000000000b';
  begin
    delete from public.studio_members where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
    assert false, 'deleting last owner succeeded';
  exception when others then
    assert sqlerrm = 'LAST_OWNER', 'expected LAST_OWNER on delete, got ' || sqlerrm;
  end;
  begin
    update public.studio_members set role = 'editor' where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
    assert false, 'downgrading last owner succeeded';
  exception when others then
    assert sqlerrm = 'LAST_OWNER', 'expected LAST_OWNER on downgrade, got ' || sqlerrm;
  end;
  begin
    update public.studio_members set user_id = 'ffffffff-0000-0000-0000-00000000000f' where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
    assert false, 'reassigning last owner succeeded';
  exception when others then
    assert sqlerrm = 'LAST_OWNER', 'expected LAST_OWNER on user_id change, got ' || sqlerrm;
  end;
  begin
    update public.studio_members set workspace_id = '22222222-0000-0000-0000-000000000002' where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
    assert false, 'moving last owner succeeded';
  exception when others then
    assert sqlerrm = 'LAST_OWNER', 'expected LAST_OWNER on workspace move, got ' || sqlerrm;
  end;
  -- non-owner changes and owner->owner updates are fine
  update public.studio_members set role = 'viewer' where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'dddddddd-0000-0000-0000-00000000000d';
  update public.studio_members set role = 'owner' where workspace_id = '11111111-0000-0000-0000-000000000001' and user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
  assert (select count(*) from public.studio_members where workspace_id = '11111111-0000-0000-0000-000000000001' and role='owner') = 1, 'A still sole owner';
end $$;

-- 7. Deleting a whole workspace (sole owner inside) must still work and cascade
do $$
begin
  delete from public.studio_workspaces where id = '22222222-0000-0000-0000-000000000002';
  assert not exists (select 1 from public.studio_members where workspace_id = '22222222-0000-0000-0000-000000000002'), 'members gone';
  assert not exists (select 1 from public.orders where workspace_id = '22222222-0000-0000-0000-000000000002'), 'orders gone';
  assert not exists (select 1 from public.order_items where order_id = '02000000-0000-0000-0000-000000000002'), 'items gone';
  assert not exists (select 1 from public.order_tracking where order_id = '02000000-0000-0000-0000-000000000002'), 'tracking gone';
  assert not exists (select 1 from public.order_payments where order_id = '02000000-0000-0000-0000-000000000002'), 'payments gone';
  assert not exists (select 1 from public.payment_reports where order_id = '02000000-0000-0000-0000-000000000002'), 'reports gone';
  assert not exists (select 1 from public.shop_settings where workspace_id = '22222222-0000-0000-0000-000000000002'), 'settings gone';
  assert not exists (select 1 from public.fx_overrides where workspace_id = '22222222-0000-0000-0000-000000000002'), 'overrides gone';
  assert not exists (select 1 from public.order_activity where workspace_id = '22222222-0000-0000-0000-000000000002'), 'activity gone';
end $$;

rollback;
