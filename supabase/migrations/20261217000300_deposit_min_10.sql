-- Deposit floor: from 50% down to 10% of the order total (the owner's decision, 16/12). Any whole % from 10 to 100 is allowed.
-- The three functions below read the floor from public._min_deposit_pct(); the two check constraints carry the same 10 as a literal.
-- Existing orders keep their deposit_pct and payments; the new range only widens what is accepted.
-- Not changed on purpose: import_legacy_orders still flags imported deposits under 50% (old Sheet import path).
-- Rollback: docs/superpowers/plans/2026-12-16-deposit-min-10-rollback.sql

create function public._min_deposit_pct() returns integer
language sql immutable parallel safe as $$ select 10 $$;
revoke all on function public._min_deposit_pct() from public, anon, authenticated;
grant execute on function public._min_deposit_pct() to service_role;

-- check constraints (names kept as before): replace the 50..100 range by 10..100
do $$
declare c text;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.orders'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%deposit_pct%' loop
    execute format('alter table public.orders drop constraint %I', c);
  end loop;
  for c in select conname from pg_constraint
           where conrelid = 'public.shop_settings'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%default_deposit_pct%' loop
    execute format('alter table public.shop_settings drop constraint %I', c);
  end loop;
end $$;
alter table public.orders add constraint orders_deposit_pct_check check (deposit_pct between 10 and 100);
alter table public.shop_settings add constraint shop_settings_default_deposit_pct_check check (default_deposit_pct between 10 and 100);

-- save_order validation (shared payload check)
create or replace function public._check_order_payload(p jsonb) returns void
language plpgsql stable set search_path = ''
as $$
declare v numeric; d date;
begin
  if coalesce((p->>'sale_price')::numeric, 0) < 0 or coalesce((p->>'vn_ship')::numeric, 0) < 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p->>'exchange_rate' is not null and (p->>'exchange_rate')::numeric <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p->>'deposit_pct' is not null and (p->>'deposit_pct')::numeric not between public._min_deposit_pct() and 100 then
    raise exception 'INVALID_DEPOSIT_PCT';
  end if;
  -- lead_days: whole number 1..120, or null (no deadline)
  if p ? 'lead_days' and jsonb_typeof(p->'lead_days') <> 'null' then
    if jsonb_typeof(p->'lead_days') <> 'number' then
      raise exception 'INVALID_LEAD_DAYS';
    end if;
    v := (p->>'lead_days')::numeric;
    if v <> trunc(v) or v < 1 or v > 120 then
      raise exception 'INVALID_LEAD_DAYS';
    end if;
  end if;
  -- ordered_at: 'YYYY-MM-DD', between 2020-01-01 and today (Vietnam time); never null
  if p ? 'ordered_at' then
    if jsonb_typeof(p->'ordered_at') <> 'string' or (p->>'ordered_at') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'INVALID_ORDERED_AT';
    end if;
    begin
      d := (p->>'ordered_at')::date;
    exception when others then
      raise exception 'INVALID_ORDERED_AT';
    end;
    if d < date '2020-01-01' or d > public._today_vn() then
      raise exception 'INVALID_ORDERED_AT';
    end if;
  end if;
end $$;

-- owner confirms a deposit: amount must reach the floor (ceil of total x min pct)
create or replace function public.confirm_deposit(p_order uuid, p_amount bigint, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders; floor_amt bigint;
begin
  o := public._lock_order(p_order, p_expected_version);
  if exists (select 1 from public.order_payments where order_id = o.id and kind = 'deposit') then
    raise exception 'DEPOSIT_EXISTS';
  end if;
  if o.status <> 'pending' then
    raise exception 'INVALID_STATE';
  end if;
  if o.sale_price is null or p_amount is null or p_amount <= 0 or p_amount > o.sale_price then
    raise exception 'INVALID_AMOUNT';
  end if;
  floor_amt := ceil(o.sale_price::numeric * public._min_deposit_pct() / 100)::bigint;   -- exact, rounded up
  if p_amount < floor_amt then
    raise exception 'DEPOSIT_BELOW_FLOOR'
      using detail = jsonb_build_object('shortBy', floor_amt - p_amount, 'floor', floor_amt)::text;
  end if;
  begin
    insert into public.order_payments(order_id, kind, amount, confirmed_by) values (o.id, 'deposit', p_amount, auth.uid());
  exception when unique_violation then
    raise exception 'DEPOSIT_EXISTS';
  end;
  update public.orders set status = 'deposited', rate_locked = true where id = o.id;
  update public.payment_reports set status = 'confirmed' where order_id = o.id and kind = 'deposit' and status = 'open';
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'deposit_confirmed', jsonb_build_object('amount', p_amount, 'floor', floor_amt));
  return public._order_json(o.id);
end $$;

-- customer picks a deposit % from the link
create or replace function public.customer_choose_deposit(p_order uuid, p_pct int) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_pct is null or p_pct < public._min_deposit_pct() or p_pct > 100 then raise exception 'INVALID_PCT'; end if;
  if exists (select 1 from public.order_payments where order_id = o.id and kind = 'deposit') then
    raise exception 'DEPOSIT_EXISTS';
  end if;
  if o.status <> 'pending' then raise exception 'ORDER_NOT_OPEN'; end if;
  if exists (select 1 from public.payment_reports where order_id = o.id and kind = 'deposit' and status = 'open') then
    raise exception 'DEPOSIT_REPORT_OPEN';
  end if;
  if o.deposit_pct is not distinct from p_pct then
    return jsonb_build_object('changed', false, 'version', o.version);
  end if;
  update public.orders set deposit_pct = p_pct, version = version + 1, updated_at = now(), updated_by = null
    where id = o.id returning * into o;
  insert into public.order_activity(workspace_id, order_id, actor, actor_label, action, detail)
    values (o.workspace_id, o.id, null, 'Khách', 'deposit_pct_chosen', jsonb_build_object('pct', p_pct));
  return jsonb_build_object('changed', true, 'version', o.version);
end $$;
