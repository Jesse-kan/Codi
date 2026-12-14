-- Owner write RPCs for orders: version check, activity log, business rules (spec 7.9).
--
-- All write RPCs are SECURITY DEFINER with an empty search_path (authenticated has no write
-- grants or policies on the tables). Because the tables use FORCE ROW LEVEL SECURITY, the
-- function owner must bypass RLS (Supabase `postgres` does; the guard below checks it).
-- Every RPC: owner check first (FORBIDDEN, also for orders that do not exist, so existence
-- is not leaked), row lock, version compare (VERSION_CONFLICT with detail {by, at}), then
-- bump version + updated_by/updated_at, one order_activity row, and return the full order.
--
-- Payload keys are snake_case column names. save_order: order_code, customer_name,
-- customer_phone, eta, notes, policy, currency, exchange_rate, sale_price, profit,
-- deposit_pct, vn_ship, items[{name,variant,qty,unit_price,ship_fee,fee_type,fee_val,
-- subtotal_vnd,image_path}], tracking[{leg,code,carrier,note}] (+ id when editing).
-- On edit, scalar keys that are absent keep their value; items/tracking replace wholesale
-- only when the key is present. Profit may be negative (a loss); other amounts may not.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = current_user and (rolsuper or rolbypassrls)) then
    raise exception 'orders_rpc migration must run as a role that is superuser or has BYPASSRLS (found %): SECURITY DEFINER functions are subject to FORCE ROW LEVEL SECURITY otherwise', current_user;
  end if;
end $$;

-- ---------------------------------------------------------------- internal helpers
-- (not callable by API roles; only used from the SECURITY DEFINER RPCs below)

create function public._new_customer_token() returns text
language sql volatile set search_path = ''
as $$
  -- 32 CSPRNG bytes -> 44 base64 chars with one '=' -> 43 chars base64url
  select replace(replace(replace(encode(extensions.gen_random_bytes(32), 'base64'), '+', '-'), '/', '_'), '=', '')
$$;

create function public._log_activity(p_ws uuid, p_order uuid, p_action text, p_detail jsonb) returns void
language sql volatile security definer set search_path = ''
as $$
  insert into public.order_activity(workspace_id, order_id, actor, actor_label, action, detail)
  values (p_ws, p_order, auth.uid(), public.member_label(auth.uid()), p_action, p_detail)
$$;

create function public._order_json(p_order uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select to_jsonb(o)
    || jsonb_build_object(
      'updated_by_label', public.member_label(o.updated_by),
      'items', coalesce((select jsonb_agg(to_jsonb(i) - 'order_id' order by i.position, i.id)
                         from public.order_items i where i.order_id = o.id), '[]'::jsonb),
      'tracking', coalesce((select jsonb_agg(to_jsonb(t) - 'order_id'
                                             order by case t.leg when 'cn' then 0 when 'intl' then 1 else 2 end, t.id)
                            from public.order_tracking t where t.order_id = o.id), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(to_jsonb(p) - 'order_id' order by p.confirmed_at, p.kind)
                            from public.order_payments p where p.order_id = o.id), '[]'::jsonb),
      'open_reports', coalesce((select jsonb_agg(to_jsonb(r) - 'order_id' order by r.created_at)
                                from public.payment_reports r where r.order_id = o.id and r.status = 'open'), '[]'::jsonb),
      'last_activity', (select to_jsonb(a) - 'workspace_id'
                        from public.order_activity a where a.order_id = o.id order by a.at desc, a.id desc limit 1))
  from public.orders o where o.id = p_order
$$;

-- Owner check + row lock + version compare for an existing order. Returns the locked row.
create function public._lock_order(p_order uuid, p_expected_version int) returns public.orders
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_order;
  if not found or not public.is_shop_owner(o.workspace_id) then
    raise exception 'FORBIDDEN';
  end if;
  select * into o from public.orders where id = p_order for update;
  if not found then
    raise exception 'FORBIDDEN';
  end if;
  if o.version is distinct from p_expected_version then
    raise exception 'VERSION_CONFLICT'
      using detail = jsonb_build_object('by', public.member_label(o.updated_by), 'at', o.updated_at)::text;
  end if;
  return o;
end $$;

create function public._bump(p_order uuid) returns void
language sql volatile security definer set search_path = ''
as $$
  update public.orders
     set version = version + 1, updated_by = auth.uid(), updated_at = clock_timestamp()
   where id = p_order
$$;

-- Replace items and/or tracking rows from a payload (a key that is absent is left alone).
create function public._replace_children(p_order uuid, p_payload jsonb) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare it jsonb; tr jsonb; n int := 0;
begin
  if p_payload ? 'items' and jsonb_typeof(p_payload->'items') = 'array' then
    delete from public.order_items where order_id = p_order;
    for it in select * from jsonb_array_elements(p_payload->'items') loop
      if coalesce((it->>'qty')::numeric, 1) < 1 or coalesce((it->>'unit_price')::numeric, 0) < 0
         or coalesce((it->>'ship_fee')::numeric, 0) < 0 or coalesce((it->>'subtotal_vnd')::numeric, 0) < 0 then
        raise exception 'INVALID_AMOUNT';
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

-- Validates the numeric fields of an order payload (shared by save_order and the importer).
create function public._check_order_payload(p jsonb) returns void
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

-- ---------------------------------------------------------------- save_order
create function public.save_order(p_workspace uuid, p_order jsonb, p_expected_version int default null)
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
       (p_order ? 'sale_price' and (p_order->>'sale_price')::numeric::bigint is distinct from o.sale_price)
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

-- ---------------------------------------------------------------- confirm_deposit
create function public.confirm_deposit(p_order uuid, p_amount bigint, p_expected_version int)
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
  floor_amt := (o.sale_price + 1) / 2;   -- ceil(sale_price / 2) in integer math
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

-- ---------------------------------------------------------------- set_step
create function public.set_step(p_order uuid, p_step int, p_vn_ship bigint, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  o := public._lock_order(p_order, p_expected_version);
  if p_step is null or p_step not between 0 and 4 then
    raise exception 'INVALID_STEP';
  end if;
  if p_vn_ship is not null and p_vn_ship < 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if o.status in ('completed', 'cancelled') then
    raise exception 'INVALID_STATE';
  end if;
  if p_step = 4 and p_vn_ship is null then
    raise exception 'VN_SHIP_REQUIRED';
  end if;
  if p_vn_ship is not null and p_vn_ship is distinct from o.vn_ship
     and exists (select 1 from public.order_payments where order_id = o.id and kind = 'settlement') then
    raise exception 'ORDER_LOCKED';
  end if;
  update public.orders set tracking_step = p_step, vn_ship = coalesce(p_vn_ship, vn_ship) where id = o.id;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'step_changed',
    jsonb_build_object('from', o.tracking_step, 'to', p_step, 'vn_ship', coalesce(p_vn_ship, o.vn_ship)));
  return public._order_json(o.id);
end $$;

-- ---------------------------------------------------------------- confirm_settlement
create function public.confirm_settlement(p_order uuid, p_amount bigint, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders; due bigint;
begin
  o := public._lock_order(p_order, p_expected_version);
  if o.status in ('completed', 'cancelled') then
    raise exception 'INVALID_STATE';
  end if;
  if not exists (select 1 from public.order_payments where order_id = o.id and kind = 'deposit') then
    raise exception 'DEPOSIT_REQUIRED';
  end if;
  if exists (select 1 from public.order_payments where order_id = o.id and kind = 'settlement') then
    raise exception 'SETTLEMENT_EXISTS';
  end if;
  if o.vn_ship is null then
    raise exception 'VN_SHIP_REQUIRED';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  -- due = sale_price + vn_ship - already paid; overpayment is accepted (owner records what arrived)
  due := coalesce(o.sale_price, 0) + o.vn_ship
         - (select coalesce(sum(amount), 0) from public.order_payments where order_id = o.id);
  if p_amount < due then
    raise exception 'SETTLEMENT_BELOW_DUE'
      using detail = jsonb_build_object('shortBy', due - p_amount, 'due', due)::text;
  end if;
  begin
    insert into public.order_payments(order_id, kind, amount, confirmed_by) values (o.id, 'settlement', p_amount, auth.uid());
  exception when unique_violation then
    raise exception 'SETTLEMENT_EXISTS';
  end;
  update public.payment_reports set status = 'confirmed' where order_id = o.id and kind = 'settlement' and status = 'open';
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'settlement_confirmed', jsonb_build_object('amount', p_amount, 'due', due));
  return public._order_json(o.id);
end $$;

-- ---------------------------------------------------------------- complete / cancel / rotate
create function public.complete_order(p_order uuid, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders; paid bigint;
begin
  o := public._lock_order(p_order, p_expected_version);
  if o.status <> 'deposited' then
    raise exception 'INVALID_STATE';
  end if;
  if o.vn_ship is null then
    raise exception 'VN_SHIP_REQUIRED';
  end if;
  select coalesce(sum(amount), 0) into paid from public.order_payments where order_id = o.id;
  if paid < coalesce(o.sale_price, 0) + o.vn_ship then
    raise exception 'NOT_FULLY_PAID'
      using detail = jsonb_build_object('paid', paid, 'due', coalesce(o.sale_price, 0) + o.vn_ship)::text;
  end if;
  update public.orders set status = 'completed' where id = o.id;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'completed', jsonb_build_object('paid', paid));
  return public._order_json(o.id);
end $$;

create function public.cancel_order(p_order uuid, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  o := public._lock_order(p_order, p_expected_version);
  if o.status in ('completed', 'cancelled') then
    raise exception 'INVALID_STATE';
  end if;
  update public.orders set status = 'cancelled' where id = o.id;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'cancelled', jsonb_build_object('from_status', o.status));
  return public._order_json(o.id);
end $$;

create function public.rotate_customer_link(p_order uuid, p_expected_version int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  o := public._lock_order(p_order, p_expected_version);
  update public.orders set customer_token = public._new_customer_token() where id = o.id;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'link_rotated', '{}'::jsonb);   -- never log tokens
  return public._order_json(o.id);
end $$;

-- ---------------------------------------------------------------- dismiss_report
-- No expected version (the customer creates reports concurrently); still bumps the order version.
create function public.dismiss_report(p_report uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare r public.payment_reports; o public.orders;
begin
  select * into r from public.payment_reports where id = p_report;
  if not found then
    raise exception 'FORBIDDEN';
  end if;
  select * into o from public.orders where id = r.order_id;
  if not public.is_shop_owner(o.workspace_id) then
    raise exception 'FORBIDDEN';
  end if;
  select * into o from public.orders where id = r.order_id for update;
  select * into r from public.payment_reports where id = p_report for update;
  if r.status <> 'open' then
    raise exception 'REPORT_NOT_OPEN';
  end if;
  update public.payment_reports set status = 'dismissed' where id = r.id;
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'report_dismissed',
    jsonb_build_object('report', r.id, 'kind', r.kind, 'amount', r.amount));
  return public._order_json(o.id);
end $$;

-- ---------------------------------------------------------------- settings and fx overrides
-- Workspace-level: logs an order_activity row with order_id NULL (key names only, no values),
-- and only when something actually changed.
create function public.save_settings(p_workspace uuid, p_settings jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare s public.shop_settings; before jsonb; keys jsonb;
begin
  if not public.is_shop_owner(p_workspace) then
    raise exception 'FORBIDDEN';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'INVALID_PAYLOAD';
  end if;
  insert into public.shop_settings(workspace_id) values (p_workspace) on conflict (workspace_id) do nothing;
  select to_jsonb(x) into before from public.shop_settings x where x.workspace_id = p_workspace;
  update public.shop_settings x set
    shop_name        = case when p_settings ? 'shop_name' then p_settings->>'shop_name' else x.shop_name end,
    shop_phone       = case when p_settings ? 'shop_phone' then p_settings->>'shop_phone' else x.shop_phone end,
    bank_id          = case when p_settings ? 'bank_id' then p_settings->>'bank_id' else x.bank_id end,
    bank_number      = case when p_settings ? 'bank_number' then p_settings->>'bank_number' else x.bank_number end,
    bank_owner       = case when p_settings ? 'bank_owner' then p_settings->>'bank_owner' else x.bank_owner end,
    deposit_policy   = case when p_settings ? 'deposit_policy' then p_settings->>'deposit_policy' else x.deposit_policy end,
    default_deposit_pct = case when p_settings ? 'default_deposit_pct'
                               then (p_settings->>'default_deposit_pct')::numeric::int else x.default_deposit_pct end,
    telegram_chat_id = case when p_settings ? 'telegram_chat_id' then p_settings->>'telegram_chat_id' else x.telegram_chat_id end,
    updated_at       = clock_timestamp()
  where x.workspace_id = p_workspace
  returning * into s;
  -- audit: key names only, never values (bank numbers etc.)
  select coalesce(jsonb_agg(n.key order by n.key), '[]'::jsonb) into keys
  from jsonb_each(to_jsonb(s)) n
  where n.key <> 'updated_at' and n.value is distinct from before -> n.key;
  if jsonb_array_length(keys) > 0 then
    perform public._log_activity(p_workspace, null, 'settings_changed', jsonb_build_object('keys', keys));
  end if;
  return to_jsonb(s);
end $$;

create function public.set_fx_override(p_workspace uuid, p_code text, p_vnd_per_unit numeric)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare c text := upper(btrim(coalesce(p_code, '')));
begin
  if not public.is_shop_owner(p_workspace) then
    raise exception 'FORBIDDEN';
  end if;
  if c !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_PAYLOAD';
  end if;
  if p_vnd_per_unit is not null and p_vnd_per_unit <= 0 then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p_vnd_per_unit is null then
    delete from public.fx_overrides where workspace_id = p_workspace and code = c;
    perform public._log_activity(p_workspace, null, 'fx_override_changed', jsonb_build_object('keys', jsonb_build_array(c)));
    return jsonb_build_object('code', c, 'vnd_per_unit', null);
  end if;
  insert into public.fx_overrides(workspace_id, code, vnd_per_unit, updated_by, updated_at)
  values (p_workspace, c, p_vnd_per_unit, auth.uid(), clock_timestamp())
  on conflict (workspace_id, code) do update
    set vnd_per_unit = excluded.vnd_per_unit, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public._log_activity(p_workspace, null, 'fx_override_changed', jsonb_build_object('keys', jsonb_build_array(c)));
  return jsonb_build_object('code', c, 'vnd_per_unit', p_vnd_per_unit);
end $$;

-- ---------------------------------------------------------------- import_legacy_orders
-- Payload: array of objects. Keys as save_order plus legacy_id (required), status
-- (pending|deposited|completed|cancelled, default pending), deposit_amount (alias depositAmount),
-- settlement_amount (alias settlementAmount). Existing status is kept as given.
-- deposited/completed + deposit_amount > 0 -> a confirmed deposit payment (no floor check:
-- legacy data) and rate_locked. completed + settlement_amount > 0 -> a settlement payment;
-- without it the order is left as is (completed, only the deposit recorded).
-- Orders that cannot be imported (missing legacy_id/order_code, already imported, duplicate
-- order_code, any other error) are skipped individually and listed in skipped_reasons;
-- the rest still import. Rule-breaking legacy data is normalised and reported in `warnings`
-- ({legacy_id, order_code, code, message}): NO_DEPOSIT_AMOUNT, DEPOSIT_OUT_OF_RANGE,
-- DEPOSIT_IGNORED_PENDING, VN_SHIP_DEFAULTED, COMPLETED_DOWNGRADED. A payment below the 50%
-- floor is never stored. More than 500 orders per call -> INVALID_PAYLOAD (send chunks <= 200).
create function public.import_legacy_orders(p_workspace uuid, p_orders jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  it jsonb; oid uuid; inserted int := 0; skipped jsonb := '[]'::jsonb;
  code text; lid text; st text; dep numeric; stl numeric; reason text; def_pct int;
  warnings jsonb := '[]'::jsonb; w jsonb; sale numeric; vship numeric; step int;
begin
  if not public.is_shop_owner(p_workspace) then
    raise exception 'FORBIDDEN';
  end if;
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' then
    raise exception 'INVALID_PAYLOAD';
  end if;
  if jsonb_array_length(p_orders) > 500 then
    raise exception 'INVALID_PAYLOAD';   -- Task 9 sends chunks of <= 200
  end if;
  select default_deposit_pct into def_pct from public.shop_settings where workspace_id = p_workspace;

  for it in select * from jsonb_array_elements(p_orders) loop
    lid := nullif(btrim(coalesce(it->>'legacy_id', '')), '');
    code := nullif(btrim(coalesce(it->>'order_code', '')), '');
    reason := null;
    if lid is null then
      reason := 'MISSING_LEGACY_ID';
    elsif code is null then
      reason := 'MISSING_ORDER_CODE';
    elsif exists (select 1 from public.orders where workspace_id = p_workspace and legacy_id = lid) then
      reason := 'ALREADY_IMPORTED';
    elsif exists (select 1 from public.orders where workspace_id = p_workspace and order_code = code) then
      reason := 'DUPLICATE_ORDER_CODE';
    end if;

    if reason is null then
      begin
        perform public._check_order_payload(it);
        st := coalesce(it->>'status', 'pending');
        dep := coalesce(it->>'deposit_amount', it->>'depositAmount')::numeric;
        stl := coalesce(it->>'settlement_amount', it->>'settlementAmount')::numeric;
        sale := (it->>'sale_price')::numeric;
        vship := (it->>'vn_ship')::numeric;
        step := coalesce((it->>'tracking_step')::numeric::int, 0);
        w := '[]'::jsonb;
        if st = 'pending' and dep is not null and dep > 0 then
          dep := null;
          w := w || jsonb_build_array(jsonb_build_object('code', 'DEPOSIT_IGNORED_PENDING', 'message', 'pending order carried a deposit amount; ignored'));
        end if;
        if st in ('deposited', 'completed') then
          if dep is null or dep <= 0 then
            st := 'pending'; dep := null;
            w := w || jsonb_build_array(jsonb_build_object('code', 'NO_DEPOSIT_AMOUNT', 'message', 'status ' || coalesce(it->>'status', '') || ' without deposit amount; imported as pending'));
          elsif sale is null or dep < ((sale::bigint + 1) / 2) or dep > sale then
            st := 'pending'; dep := null;
            w := w || jsonb_build_array(jsonb_build_object('code', 'DEPOSIT_OUT_OF_RANGE', 'message', 'deposit below 50% floor or above sale price; imported as pending without payment'));
          end if;
        end if;
        if step = 4 and vship is null then
          vship := 0;
          w := w || jsonb_build_array(jsonb_build_object('code', 'VN_SHIP_DEFAULTED', 'message', 'step 4 without vn_ship; set to 0'));
        end if;
        if st = 'completed' and not (stl is not null and stl > 0) and not (dep = sale and coalesce(vship, 0) = 0) then
          st := 'deposited';
          w := w || jsonb_build_array(jsonb_build_object('code', 'COMPLETED_DOWNGRADED', 'message', 'completed without settlement payment; imported as deposited'));
        end if;
        insert into public.orders(workspace_id, order_code, customer_name, customer_phone, eta, notes, policy,
                                  currency, exchange_rate, sale_price, profit, deposit_pct, vn_ship, status,
                                  tracking_step, customer_token, version, legacy_id, created_by, updated_by)
        values (p_workspace, code, it->>'customer_name', it->>'customer_phone', it->>'eta', it->>'notes',
                it->>'policy', it->>'currency', (it->>'exchange_rate')::numeric,
                sale::bigint, (it->>'profit')::numeric::bigint,
                coalesce((it->>'deposit_pct')::numeric::int, def_pct, 50), vship::bigint, st,
                step,
                public._new_customer_token(), 1, lid, auth.uid(), auth.uid())
        returning id into oid;
        perform public._replace_children(oid, it);
        if st in ('deposited', 'completed') and dep is not null and dep > 0 then
          insert into public.order_payments(order_id, kind, amount, confirmed_by)
          values (oid, 'deposit', dep::bigint, auth.uid());
          update public.orders set rate_locked = true where id = oid;
          if st = 'completed' and stl is not null and stl > 0 then
            insert into public.order_payments(order_id, kind, amount, confirmed_by)
            values (oid, 'settlement', stl::bigint, auth.uid());
          end if;
        end if;
        perform public._log_activity(p_workspace, oid, 'created', jsonb_build_object('imported', true, 'legacy_id', lid));
        inserted := inserted + 1;
        select coalesce(jsonb_agg(x || jsonb_build_object('legacy_id', lid, 'order_code', code)), '[]'::jsonb)
          into w from jsonb_array_elements(w) x;
        warnings := warnings || w;
      exception when others then
        reason := case when sqlerrm = 'INVALID_AMOUNT' or sqlerrm = 'INVALID_DEPOSIT_PCT' then sqlerrm
                       else 'INVALID: ' || sqlerrm end;
      end;
    end if;

    if reason is not null then
      skipped := skipped || jsonb_build_array(jsonb_build_object('legacy_id', lid, 'order_code', code, 'reason', reason));
    end if;
  end loop;

  return jsonb_build_object('inserted', inserted, 'skipped', jsonb_array_length(skipped), 'skipped_reasons', skipped, 'warnings', warnings);
end $$;

-- ---------------------------------------------------------------- privileges
-- Explicit: default privileges on Supabase would otherwise grant EXECUTE to anon/authenticated.
do $$
declare f text;
begin
  foreach f in array array[
    'public._new_customer_token()', 'public._log_activity(uuid,uuid,text,jsonb)', 'public._order_json(uuid)',
    'public._lock_order(uuid,int)', 'public._bump(uuid)', 'public._replace_children(uuid,jsonb)',
    'public._check_order_payload(jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.save_order(uuid,jsonb,int)', 'public.confirm_deposit(uuid,bigint,int)',
    'public.set_step(uuid,int,bigint,int)', 'public.confirm_settlement(uuid,bigint,int)',
    'public.complete_order(uuid,int)', 'public.cancel_order(uuid,int)',
    'public.rotate_customer_link(uuid,int)', 'public.dismiss_report(uuid)',
    'public.save_settings(uuid,jsonb)', 'public.set_fx_override(uuid,text,numeric)',
    'public.import_legacy_orders(uuid,jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
