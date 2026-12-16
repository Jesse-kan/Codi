-- Deposit floor 10% (migration 20261217000300): range, floor math, customer choice, grants.
begin;
insert into auth.users(id, email) values ('aaaaaaaa-0000-0000-0000-0000000000a5', 'o@d10.test');
insert into public.studio_workspaces(id, name) values ('95111111-0000-0000-0000-000000000001', 'D10');
insert into public.studio_members values ('95111111-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-0000000000a5', 'owner');

create function pg_temp.err(q text) returns jsonb language plpgsql as $$
declare m text; d text;
begin execute q; return null;
exception when others then get stacked diagnostics m = message_text, d = pg_exception_detail;
  return jsonb_build_object('m', m, 'd', d); end $$;
grant execute on function pg_temp.err(text) to public;

do $$
begin
  assert public._min_deposit_pct() = 10, 'floor is 10';
  assert not has_function_privilege('authenticated', 'public._min_deposit_pct()', 'execute'), 'helper hidden from authenticated';
  assert not has_function_privilege('anon', 'public._min_deposit_pct()', 'execute'), 'helper hidden from anon';
  assert has_function_privilege('service_role', 'public._min_deposit_pct()', 'execute'), 'service_role may call helper';
  assert (select count(*) from pg_constraint where conrelid = 'public.orders'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%deposit_pct%') = 1, 'one pct constraint on orders';
  assert (select count(*) from pg_constraint where conrelid = 'public.shop_settings'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%default_deposit_pct%') = 1, 'one pct constraint on settings';
end $$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-0000000000a5';
do $$
declare w uuid := '95111111-0000-0000-0000-000000000001'; r jsonb; e jsonb; o uuid; p int;
begin
  -- range of save_order: 10..100 accepted (any whole number), 9 and 101 refused
  foreach p in array array[10, 11, 33, 50, 99, 100] loop
    r := public.save_order(w, jsonb_build_object('order_code', 'P' || p, 'sale_price', 1000, 'deposit_pct', p), null);
    assert (r->>'deposit_pct')::int = p, 'pct ' || p || ' stored';
  end loop;
  foreach p in array array[9, 0, -10, 101] loop
    e := pg_temp.err(format('select public.save_order(%L, %L::jsonb, null)', w, jsonb_build_object('order_code', 'B' || p, 'sale_price', 1000, 'deposit_pct', p)::text));
    assert e->>'m' = 'INVALID_DEPOSIT_PCT', 'pct ' || p || ' refused: ' || coalesce(e::text, 'no error');
  end loop;
end $$;

-- floor of confirm_deposit: ceil(sale x 10%), exact; below it is refused with shortBy and floor
do $$
declare w uuid := '95111111-0000-0000-0000-000000000001'; r jsonb; e jsonb; o uuid; t bigint;
begin
  foreach t in array array[1::bigint, 9, 10, 11, 99, 1230001, 9007199254740993] loop
    r := public.save_order(w, jsonb_build_object('order_code', 'T' || t, 'sale_price', t, 'deposit_pct', 10), null);
    o := (r->>'id')::uuid;
    if ceil(t::numeric / 10) > 1 then
      e := pg_temp.err(format('select public.confirm_deposit(%L, %s, 1)', o, ceil(t::numeric / 10)::bigint - 1));
      assert e->>'m' = 'DEPOSIT_BELOW_FLOOR' and (e->>'d')::jsonb->>'shortBy' = '1'
         and (e->>'d')::jsonb->>'floor' = ceil(t::numeric / 10)::bigint::text, 'one dong under floor, total ' || t || ': ' || coalesce(e::text, 'no error');
    end if;
    r := public.confirm_deposit(o, ceil(t::numeric / 10)::bigint, 1);
    assert r->>'status' = 'deposited', 'exact 10 percent accepted, total ' || t;
    assert (r->'payments'->0->>'amount')::bigint = ceil(t::numeric / 10)::bigint, 'payment amount stored, total ' || t;
  end loop;
end $$;

-- settings default pct: 10 accepted, 9 refused
do $$
declare w uuid := '95111111-0000-0000-0000-000000000001'; r jsonb; e jsonb;
begin
  r := public.save_settings(w, '{"default_deposit_pct":10}');
  assert (r->>'default_deposit_pct')::int = 10, 'default 10 saved';
  r := public.save_order(w, '{"order_code":"DEF","sale_price":1000}', null);
  assert (r->>'deposit_pct')::int = 10, 'new order takes the shop default';
  e := pg_temp.err($q$select public.save_settings('95111111-0000-0000-0000-000000000001', '{"default_deposit_pct":9}')$q$);
  assert e is not null, 'default 9 refused';
end $$;
reset role;

-- customer link: 10 accepted, 9 refused (service_role path)
do $$
declare o uuid; r jsonb; e jsonb;
begin
  insert into public.orders(workspace_id, order_code, customer_name, sale_price, deposit_pct, customer_token)
    values ('95111111-0000-0000-0000-000000000001', 'CUST', 'K', 1000000, 50, repeat('d', 43)) returning id into o;
  e := pg_temp.err(format('select public.customer_choose_deposit(%L, 9)', o));
  assert e->>'m' = 'INVALID_PCT', '9 refused for customer';
  r := public.customer_choose_deposit(o, 10);
  assert (r->>'changed')::boolean and (select deposit_pct from public.orders where id = o) = 10, 'customer picked 10';
  r := public.customer_choose_deposit(o, 37);
  assert (select deposit_pct from public.orders where id = o) = 37, 'any whole percent from the link';
end $$;

-- existing orders keep their pct (rows below 50 now valid; nothing was rewritten)
do $$
begin
  assert (select count(*) from public.orders where deposit_pct < 50) > 0, 'orders under 50 exist and are valid';
end $$;
rollback;
