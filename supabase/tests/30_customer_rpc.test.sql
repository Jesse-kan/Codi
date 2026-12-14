-- Customer RPCs: run as service_role; anon/authenticated denied.
begin;
insert into auth.users(id, email) values ('aaaaaaaa-0000-0000-0000-0000000000a1', 'o@c.test');
insert into public.studio_workspaces(id, name) values ('31111111-0000-0000-0000-000000000001', 'CW');
insert into public.studio_members values ('31111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-0000000000a1', 'owner');
insert into public.orders(id, workspace_id, order_code, customer_name, sale_price, deposit_pct, customer_token) values
  ('31000000-0000-0000-0000-000000000001', '31111111-0000-0000-0000-000000000001', 'C1', 'K', 1000000, 50, repeat('a', 43)),
  ('31000000-0000-0000-0000-000000000002', '31111111-0000-0000-0000-000000000001', 'C2', 'K', 1000000, 50, repeat('b', 43)),
  ('31000000-0000-0000-0000-000000000003', '31111111-0000-0000-0000-000000000001', 'C3', 'K', 1000000, 50, repeat('c', 43));

create function pg_temp.errm(q text) returns text language plpgsql as $$
begin execute q; return null; exception when others then return sqlerrm; end $$;
grant execute on function pg_temp.errm(text) to public;

-- structure
do $$
declare f text;
begin
  foreach f in array array['customer_choose_deposit(uuid,integer)', 'customer_report_transfer(uuid,text,bigint)'] loop
    assert (select prosecdef from pg_proc where oid = ('public.' || f)::regprocedure), f || ' secdef';
    assert (select coalesce(proconfig @> array['search_path=""'], false) from pg_proc where oid = ('public.' || f)::regprocedure), f || ' search_path';
    assert has_function_privilege('service_role', 'public.' || f, 'execute'), f || ' service_role';
    assert not has_function_privilege('authenticated', 'public.' || f, 'execute'), f || ' authenticated';
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), f || ' anon';
    assert not has_function_privilege('public', 'public.' || f, 'execute'), f || ' public';
  end loop;
end $$;

set local role anon;
do $$ begin
  assert pg_temp.errm($q$select public.customer_choose_deposit('31000000-0000-0000-0000-000000000001', 60)$q$) like 'permission denied%', 'anon choose';
  assert pg_temp.errm($q$select public.customer_report_transfer('31000000-0000-0000-0000-000000000001', 'deposit', 5)$q$) like 'permission denied%', 'anon report';
end $$;
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a1';
do $$ begin
  assert pg_temp.errm($q$select public.customer_choose_deposit('31000000-0000-0000-0000-000000000001', 60)$q$) like 'permission denied%', 'auth choose';
  assert pg_temp.errm($q$select public.customer_report_transfer('31000000-0000-0000-0000-000000000001', 'deposit', 5)$q$) like 'permission denied%', 'auth report';
end $$;
reset role;

set local role service_role;
do $$
declare r jsonb; o1 uuid := '31000000-0000-0000-0000-000000000001'; o2 uuid := '31000000-0000-0000-0000-000000000002';
        o3 uuid := '31000000-0000-0000-0000-000000000003';
begin
  -- validation
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 49)', o1)) = 'INVALID_PCT', '49';
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 101)', o1)) = 'INVALID_PCT', '101';
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 60)', gen_random_uuid())) = 'NOT_FOUND', 'missing';
  -- change
  r := public.customer_choose_deposit(o1, 70);
  assert r = '{"changed": true, "version": 2}', 'changed: ' || r;
  assert (select deposit_pct from public.orders where id = o1) = 70, 'pct stored';
  assert (select count(*) from public.order_activity where order_id = o1 and action = 'deposit_pct_chosen'
          and actor is null and actor_label = 'Khách' and detail = '{"pct":70}') = 1, 'one activity';
  -- same pct: no-op
  r := public.customer_choose_deposit(o1, 70);
  assert r = '{"changed": false, "version": 2}', 'no-op: ' || r;
  assert (select version from public.orders where id = o1) = 2, 'version unchanged';
  assert (select count(*) from public.order_activity where order_id = o1) = 1, 'no extra activity';

  -- open deposit report blocks choose
  r := public.customer_report_transfer(o1, 'deposit', 700000);
  assert r = '{"inserted": true}', 'first report';
  r := public.customer_report_transfer(o1, 'deposit', 700000);
  assert r = '{"inserted": false}', 'second report conflicts';
  assert (select count(*) from public.payment_reports where order_id = o1) = 1, 'one report row';
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 80)', o1)) = 'DEPOSIT_REPORT_OPEN', 'report blocks choose';
  assert (select deposit_pct from public.orders where id = o1) = 70, 'pct unchanged under report';
  assert pg_temp.errm(format('select public.customer_report_transfer(%L, ''deposit'', 0)', o1)) = 'INVALID_AMOUNT', 'amount';

  -- deposit confirmed (as owner would): choose -> DEPOSIT_EXISTS, report -> PAYMENT_EXISTS
  insert into public.order_payments(order_id, kind, amount) values (o2, 'deposit', 500000);
  update public.orders set status = 'deposited' where id = o2;
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 90)', o2)) = 'DEPOSIT_EXISTS', 'choose after deposit';
  assert (select deposit_pct from public.orders where id = o2) = 50, 'pct unchanged after deposit';
  assert (select count(*) from public.order_activity where order_id = o2) = 0, 'no activity after deposit';
  assert pg_temp.errm(format('select public.customer_report_transfer(%L, ''deposit'', 500000)', o2)) = 'PAYMENT_EXISTS', 'report after payment';
  assert (select count(*) from public.payment_reports where order_id = o2) = 0, 'no report row';
  -- settlement report still fine for the same order
  r := public.customer_report_transfer(o2, 'settlement', 500000);
  assert r = '{"inserted": true}', 'settlement report';

  -- closed order
  update public.orders set status = 'cancelled' where id = o3;
  assert pg_temp.errm(format('select public.customer_choose_deposit(%L, 90)', o3)) = 'ORDER_NOT_OPEN', 'closed choose';
  assert pg_temp.errm(format('select public.customer_report_transfer(%L, ''deposit'', 5)', o3)) = 'ORDER_NOT_OPEN', 'closed report';
end $$;
reset role;
rollback;
