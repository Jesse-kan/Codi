-- Fix wave: freeze items after any payment, cancel dismisses open reports,
-- customer deposit choice clears updated_by, image paths confined to the order's workspace.
-- Function bodies are identical to the originals (20261214000200 / 250) except where noted.

-- _replace_children: + INVALID_IMAGE_PATH guard
create or replace function public._replace_children(p_order uuid, p_payload jsonb) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare it jsonb; tr jsonb; n int := 0; ws uuid;
begin
  select workspace_id into ws from public.orders where id = p_order;
  if p_payload ? 'items' and jsonb_typeof(p_payload->'items') = 'array' then
    delete from public.order_items where order_id = p_order;
    for it in select * from jsonb_array_elements(p_payload->'items') loop
      if coalesce((it->>'qty')::numeric, 1) < 1 or coalesce((it->>'unit_price')::numeric, 0) < 0
         or coalesce((it->>'ship_fee')::numeric, 0) < 0 or coalesce((it->>'subtotal_vnd')::numeric, 0) < 0 then
        raise exception 'INVALID_AMOUNT';
      end if;
      -- image paths must live under this order's workspace folder (or be absent)
      if nullif(it->>'image_path', '') is not null and split_part(it->>'image_path', '/', 1) <> ws::text then
        raise exception 'INVALID_IMAGE_PATH';
      end if;
      insert into public.order_items(order_id, position, name, variant, qty, unit_price, ship_fee,
                                     fee_type, fee_val, subtotal_vnd, image_path)
      values (p_order, n, it->>'name', it->>'variant', coalesce((it->>'qty')::numeric::int, 1),
              (it->>'unit_price')::numeric, (it->>'ship_fee')::numeric, it->>'fee_type',
              (it->>'fee_val')::numeric, (it->>'subtotal_vnd')::numeric::bigint, it->>'image_path');
      n := n + 1;
    end loop;
  end if;
  if p_payload ? 'tracking' and jsonb_typeof(p_payload->'tracking') = 'array' then
    delete from public.order_tracking where order_id = p_order;
    for tr in select * from jsonb_array_elements(p_payload->'tracking') loop
      insert into public.order_tracking(order_id, leg, code, carrier, note)
      values (p_order, tr->>'leg', tr->>'code', tr->>'carrier', tr->>'note');
    end loop;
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

-- cancel_order: also dismisses open payment_reports (+ report_dismissed activity per report)
create or replace function public.cancel_order(p_order uuid, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders; r public.payment_reports;
begin
  o := public._lock_order(p_order, p_expected_version);
  if o.status in ('completed', 'cancelled') then
    raise exception 'INVALID_STATE';
  end if;
  update public.orders set status = 'cancelled' where id = o.id;
  -- a cancelled order must not keep open transfer reports (same effect as dismiss_report)
  for r in select * from public.payment_reports where order_id = o.id and status = 'open' order by created_at, id for update loop
    update public.payment_reports set status = 'dismissed' where id = r.id;
    perform public._log_activity(o.workspace_id, o.id, 'report_dismissed',
      jsonb_build_object('report', r.id, 'kind', r.kind, 'amount', r.amount));
  end loop;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'cancelled', jsonb_build_object('from_status', o.status));
  return public._order_json(o.id);
end $$;

-- customer_choose_deposit: updated_by = null (no owner is the actor of a customer change)
create or replace function public.customer_choose_deposit(p_order uuid, p_pct int) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_pct is null or p_pct < 50 or p_pct > 100 then raise exception 'INVALID_PCT'; end if;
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

revoke all on function public._replace_children(uuid,jsonb) from public, anon, authenticated;
revoke all on function public.save_order(uuid,jsonb,int), public.cancel_order(uuid,int) from public, anon;
grant execute on function public.save_order(uuid,jsonb,int), public.cancel_order(uuid,int) to authenticated;
revoke all on function public.customer_choose_deposit(uuid, int) from public, anon, authenticated;
grant execute on function public.customer_choose_deposit(uuid, int) to service_role;
