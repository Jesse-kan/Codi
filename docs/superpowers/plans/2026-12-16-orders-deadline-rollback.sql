-- Rollback for supabase/migrations/20261217000100_orders_deadline.sql.
-- Run by hand in the Supabase SQL Editor ONLY if you want to undo phase 1.
-- It drops the new functions, the trigger and the columns ordered_at / lead_days / due_date
-- (the typed order dates and lead days are LOST). Existing orders and the old `eta` note are untouched.
-- After rolling back, also revert the order page (don-hang-staging) to the previous version.

drop function if exists public.orders_to_check(uuid, date);
drop function if exists public._orders_to_check(uuid, date);
drop trigger if exists orders_default_ordered_at on public.orders;
drop function if exists public._orders_default_ordered_at();

-- previous _check_order_payload (20261214000200)
create or replace function public._check_order_payload(p jsonb) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if coalesce((p->>'sale_price')::numeric, 0) < 0 or coalesce((p->>'vn_ship')::numeric, 0) < 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p->>'exchange_rate' is not null and (p->>'exchange_rate')::numeric <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p->>'deposit_pct' is not null and (p->>'deposit_pct')::numeric not between 50 and 100 then
    raise exception 'INVALID_DEPOSIT_PCT';
  end if;
end $$;

-- save_order: ORDER_LOCKED also when `items` is sent, or profit differs, once any payment exists
create or replace function public.save_order(p_workspace uuid, p_order jsonb, p_expected_version int default null)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  o public.orders;
  oid uuid;
  def_pct int;
  changed jsonb;
begin
  if not public.is_shop_owner(p_workspace) then
    raise exception 'FORBIDDEN';
  end if;
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    raise exception 'INVALID_PAYLOAD';
  end if;
  perform public._check_order_payload(p_order);

  if p_expected_version is null then
    -- create
    if nullif(btrim(coalesce(p_order->>'order_code', '')), '') is null then
      raise exception 'ORDER_CODE_REQUIRED';
    end if;
    select default_deposit_pct into def_pct from public.shop_settings where workspace_id = p_workspace;
    begin
      insert into public.orders(workspace_id, order_code, customer_name, customer_phone, eta, notes, policy,
                                currency, exchange_rate, sale_price, profit, deposit_pct, vn_ship,
                                customer_token, version, created_by, updated_by)
      values (p_workspace, btrim(p_order->>'order_code'), p_order->>'customer_name', p_order->>'customer_phone',
              p_order->>'eta', p_order->>'notes', p_order->>'policy', p_order->>'currency',
              (p_order->>'exchange_rate')::numeric, (p_order->>'sale_price')::numeric::bigint,
              (p_order->>'profit')::numeric::bigint,
              coalesce((p_order->>'deposit_pct')::numeric::int, def_pct, 50),
              (p_order->>'vn_ship')::numeric::bigint,
              public._new_customer_token(), 1, auth.uid(), auth.uid())
      returning id into oid;
    exception when unique_violation then
      raise exception 'DUPLICATE_ORDER_CODE';
    end;
    perform public._replace_children(oid, p_order);
    perform public._log_activity(p_workspace, oid, 'created', jsonb_build_object('order_code', btrim(p_order->>'order_code')));
    return public._order_json(oid);
  end if;

  -- edit
  if p_order->>'id' is null then
    raise exception 'INVALID_PAYLOAD';
  end if;
  select * into o from public.orders where id = (p_order->>'id')::uuid and workspace_id = p_workspace;
  if not found then
    raise exception 'NOT_FOUND';
  end if;
  o := public._lock_order(o.id, p_expected_version);

  if o.status in ('completed', 'cancelled') then
    raise exception 'INVALID_STATE';
  end if;
  if o.rate_locked and (
       (p_order ? 'currency' and (p_order->>'currency') is distinct from o.currency)
    or (p_order ? 'exchange_rate' and (p_order->>'exchange_rate')::numeric is distinct from o.exchange_rate)) then
    raise exception 'RATE_LOCKED';
  end if;
  if o.tracking_step = 4 and p_order ? 'vn_ship' and p_order->>'vn_ship' is null then
    raise exception 'VN_SHIP_REQUIRED';
  end if;
  -- once any payment exists the money terms are frozen; vn_ship freezes with the settlement
  if exists (select 1 from public.order_payments where order_id = o.id) and (
       p_order ? 'items'
    or (p_order ? 'sale_price' and (p_order->>'sale_price')::numeric::bigint is distinct from o.sale_price)
    or (p_order ? 'profit' and (p_order->>'profit')::numeric::bigint is distinct from o.profit)
    or (p_order ? 'deposit_pct' and (p_order->>'deposit_pct')::numeric::int is distinct from o.deposit_pct)) then
    raise exception 'ORDER_LOCKED';
  end if;
  if exists (select 1 from public.order_payments where order_id = o.id and kind = 'settlement')
     and p_order ? 'vn_ship' and (p_order->>'vn_ship')::numeric::bigint is distinct from o.vn_ship then
    raise exception 'ORDER_LOCKED';
  end if;

  begin
    update public.orders set
      order_code     = case when p_order ? 'order_code' then btrim(p_order->>'order_code') else order_code end,
      customer_name  = case when p_order ? 'customer_name' then p_order->>'customer_name' else customer_name end,
      customer_phone = case when p_order ? 'customer_phone' then p_order->>'customer_phone' else customer_phone end,
      eta            = case when p_order ? 'eta' then p_order->>'eta' else eta end,
      notes          = case when p_order ? 'notes' then p_order->>'notes' else notes end,
      policy         = case when p_order ? 'policy' then p_order->>'policy' else policy end,
      currency       = case when p_order ? 'currency' then p_order->>'currency' else currency end,
      exchange_rate  = case when p_order ? 'exchange_rate' then (p_order->>'exchange_rate')::numeric else exchange_rate end,
      sale_price     = case when p_order ? 'sale_price' then (p_order->>'sale_price')::numeric::bigint else sale_price end,
      profit         = case when p_order ? 'profit' then (p_order->>'profit')::numeric::bigint else profit end,
      deposit_pct    = case when p_order ? 'deposit_pct' then (p_order->>'deposit_pct')::numeric::int else deposit_pct end,
      vn_ship        = case when p_order ? 'vn_ship' then (p_order->>'vn_ship')::numeric::bigint else vn_ship end
    where id = o.id;
  exception when unique_violation then
    raise exception 'DUPLICATE_ORDER_CODE';
  end;
  perform public._replace_children(o.id, p_order);
  perform public._bump(o.id);

  select coalesce(jsonb_agg(n.key order by n.key), '[]'::jsonb) into changed
  from jsonb_each(to_jsonb((select x from public.orders x where x.id = o.id))) n
  where n.value is distinct from to_jsonb(o) -> n.key
    and n.key not in ('version', 'updated_at', 'updated_by');
  perform public._log_activity(o.workspace_id, o.id, 'edited', jsonb_build_object(
    'changed', changed, 'items_replaced', p_order ? 'items', 'tracking_replaced', p_order ? 'tracking'));
  return public._order_json(o.id);
end $$;

revoke all on function public.save_order(uuid,jsonb,int) from public, anon;
grant execute on function public.save_order(uuid,jsonb,int) to authenticated;

drop index if exists public.orders_open_due_idx;
alter table public.orders drop column if exists due_date;
alter table public.orders drop constraint if exists orders_lead_days_range;
alter table public.orders drop column if exists lead_days;
alter table public.orders drop column if exists ordered_at;
drop function if exists public._today_vn();
