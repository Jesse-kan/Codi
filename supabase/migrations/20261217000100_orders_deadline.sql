-- Phase 1 of the Orders upgrade: order date, lead days, computed due date and the "Cần check" list.
-- Plan: docs/superpowers/plans/2026-12-16-orders-han-ve-giai-doan-1.md
-- Additive only (no drop, no rename). Existing orders get ordered_at from created_at (Vietnam time)
-- and keep lead_days empty ("Chưa đặt hạn"). The old text column orders.eta stays as a free note.
-- Rollback: docs/superpowers/plans/2026-12-16-orders-deadline-rollback.sql

-- ---------------------------------------------------------------- columns
alter table public.orders add column ordered_at date;
alter table public.orders add column lead_days int;

update public.orders
   set ordered_at = (created_at at time zone 'Asia/Ho_Chi_Minh')::date
 where ordered_at is null;

alter table public.orders alter column ordered_at set not null;
alter table public.orders add constraint orders_lead_days_range
  check (lead_days is null or lead_days between 1 and 120);
-- expected arrival date; null while lead_days is empty
alter table public.orders add column due_date date generated always as (ordered_at + lead_days) stored;

create index orders_open_due_idx on public.orders (workspace_id, due_date)
  where tracking_step < 4 and status in ('pending', 'deposited') and due_date is not null;

-- ---------------------------------------------------------------- helpers
-- Today's date in Vietnam (all deadline rules use this, never the server's UTC date).
create function public._today_vn() returns date
language sql stable set search_path = ''
as $$ select (now() at time zone 'Asia/Ho_Chi_Minh')::date $$;

-- A row inserted without ordered_at (e.g. import_legacy_orders) gets it from created_at.
create function public._orders_default_ordered_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.ordered_at is null then
    new.ordered_at := (new.created_at at time zone 'Asia/Ho_Chi_Minh')::date;
  end if;
  return new;
end $$;
create trigger orders_default_ordered_at before insert on public.orders
  for each row execute function public._orders_default_ordered_at();

revoke all on function public._today_vn() from public, anon, authenticated;
revoke all on function public._orders_default_ordered_at() from public, anon, authenticated;
grant execute on function public._today_vn() to service_role;

-- ---------------------------------------------------------------- payload validation
-- Same as 20261214000200 plus ordered_at / lead_days. Now `stable` (it reads the clock).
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
  if p->>'deposit_pct' is not null and (p->>'deposit_pct')::numeric not between 50 and 100 then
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

-- ---------------------------------------------------------------- save_order
-- save_order: same body as 20261214000400 plus ordered_at / lead_days (create defaults: today VN, 9 days;
-- edit: absent key keeps the value, null lead_days clears the deadline; not part of the money freeze)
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
                                ordered_at, lead_days,
                                customer_token, version, created_by, updated_by)
      values (p_workspace, btrim(p_order->>'order_code'), p_order->>'customer_name', p_order->>'customer_phone',
              p_order->>'eta', p_order->>'notes', p_order->>'policy', p_order->>'currency',
              (p_order->>'exchange_rate')::numeric, (p_order->>'sale_price')::numeric::bigint,
              (p_order->>'profit')::numeric::bigint,
              coalesce((p_order->>'deposit_pct')::numeric::int, def_pct, 50),
              (p_order->>'vn_ship')::numeric::bigint,
              coalesce((p_order->>'ordered_at')::date, public._today_vn()),
              case when p_order ? 'lead_days' then (p_order->>'lead_days')::numeric::int else 9 end,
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
      vn_ship        = case when p_order ? 'vn_ship' then (p_order->>'vn_ship')::numeric::bigint else vn_ship end,
      ordered_at     = case when p_order ? 'ordered_at' then (p_order->>'ordered_at')::date else ordered_at end,
      lead_days      = case when p_order ? 'lead_days' then (p_order->>'lead_days')::numeric::int else lead_days end
    where id = o.id;
  exception when unique_violation then
    raise exception 'DUPLICATE_ORDER_CODE';
  end;
  perform public._replace_children(o.id, p_order);
  perform public._bump(o.id);

  select coalesce(jsonb_agg(n.key order by n.key), '[]'::jsonb) into changed
  from jsonb_each(to_jsonb((select x from public.orders x where x.id = o.id))) n
  where n.value is distinct from to_jsonb(o) -> n.key
    and n.key not in ('version', 'updated_at', 'updated_by', 'due_date');
  perform public._log_activity(o.workspace_id, o.id, 'edited', jsonb_build_object(
    'changed', changed, 'items_replaced', p_order ? 'items', 'tracking_replaced', p_order ? 'tracking'));
  return public._order_json(o.id);
end $$;

revoke all on function public.save_order(uuid,jsonb,int) from public, anon;
grant execute on function public.save_order(uuid,jsonb,int) to authenticated;

-- ---------------------------------------------------------------- "Cần check" list
-- ONE place for the deadline rule. Not yet arrived = tracking_step < 4 and status pending/deposited.
-- overdue: today > due_date. soon: 0..2 days left. Order: overdue first, deposited before pending,
-- then most days late (for "soon": closest due date), then order_code.
-- Returns {today, items:[{id, order_code, customer_name, status, tracking_step, due_date, state,
-- days_late, days_left}], no_deadline: n}. No phone, address or profit.
create function public._orders_to_check(p_workspace uuid, p_today date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  with t as (select coalesce(p_today, public._today_vn()) as today),
  open_orders as (
    select o.* from public.orders o
    where o.workspace_id = p_workspace and o.status in ('pending', 'deposited') and o.tracking_step < 4
  ),
  c as (
    select o.id, o.order_code, o.customer_name, o.status, o.tracking_step, o.due_date,
           (t.today - o.due_date) as late
    from open_orders o, t
    where o.due_date is not null and o.due_date - t.today <= 2
  )
  select jsonb_build_object(
    'today', (select today from t),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'order_code', c.order_code, 'customer_name', c.customer_name, 'status', c.status,
        'tracking_step', c.tracking_step, 'due_date', c.due_date,
        'state', case when c.late > 0 then 'overdue' else 'soon' end,
        'days_late', greatest(c.late, 0), 'days_left', greatest(-c.late, 0))
        order by (c.late > 0) desc, (c.status = 'deposited') desc, c.late desc, c.order_code)
      from c), '[]'::jsonb),
    'no_deadline', (select count(*) from open_orders where due_date is null))
$$;

create function public.orders_to_check(p_workspace uuid, p_today date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(p_workspace) then
    raise exception 'FORBIDDEN';
  end if;
  return public._orders_to_check(p_workspace, p_today);
end $$;

revoke all on function public._orders_to_check(uuid, date) from public, anon, authenticated;
grant execute on function public._orders_to_check(uuid, date) to service_role;
revoke all on function public.orders_to_check(uuid, date) from public, anon;
grant execute on function public.orders_to_check(uuid, date) to authenticated, service_role;
