-- Task 9 fix: import_legacy_orders accepts an optional `created_at` (valid timestamptz, 2000-01-01 <= x <= now;
-- otherwise now()). Same signature, SECURITY DEFINER, empty search_path, EXECUTE for authenticated only.
-- Migration 200 is left untouched (already applied).

create or replace function public.import_legacy_orders(p_workspace uuid, p_orders jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  it jsonb; oid uuid; inserted int := 0; skipped jsonb := '[]'::jsonb;
  code text; lid text; st text; dep numeric; stl numeric; reason text; def_pct int;
  warnings jsonb := '[]'::jsonb; w jsonb; sale numeric; vship numeric; step int; cr timestamptz;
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
        -- optional created_at: a valid timestamp between 2000-01-01 and now; anything else -> now()
        cr := null;
        begin
          cr := (it->>'created_at')::timestamptz;
        exception when others then
          cr := null;
        end;
        if cr is not null and (cr > clock_timestamp() or cr < timestamptz '2000-01-01 00:00:00+00') then
          cr := null;
        end if;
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
                                  tracking_step, customer_token, version, legacy_id, created_by, updated_by, created_at)
        values (p_workspace, code, it->>'customer_name', it->>'customer_phone', it->>'eta', it->>'notes',
                it->>'policy', it->>'currency', (it->>'exchange_rate')::numeric,
                sale::bigint, (it->>'profit')::numeric::bigint,
                coalesce((it->>'deposit_pct')::numeric::int, def_pct, 50), vship::bigint, st,
                step,
                public._new_customer_token(), 1, lid, auth.uid(), auth.uid(), coalesce(cr, clock_timestamp()))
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

revoke all on function public.import_legacy_orders(uuid, jsonb) from public, anon;
grant execute on function public.import_legacy_orders(uuid, jsonb) to authenticated;
