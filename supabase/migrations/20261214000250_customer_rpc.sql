-- Customer-link writes (order-link Edge Function, service role only).
-- Both lock the order row so they serialize with the owner RPCs (confirm_deposit etc.).
-- Customers never hold a Supabase session: EXECUTE is granted to service_role alone.

create function public.customer_choose_deposit(p_order uuid, p_pct int) returns jsonb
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
  update public.orders set deposit_pct = p_pct, version = version + 1, updated_at = now()
    where id = o.id returning * into o;
  insert into public.order_activity(workspace_id, order_id, actor, actor_label, action, detail)
    values (o.workspace_id, o.id, null, 'Khách', 'deposit_pct_chosen', jsonb_build_object('pct', p_pct));
  return jsonb_build_object('changed', true, 'version', o.version);
end $$;

create function public.customer_report_transfer(p_order uuid, p_kind text, p_amount bigint) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders; n int;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_kind is null or p_kind not in ('deposit', 'settlement') then raise exception 'INVALID_KIND'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  if o.status in ('cancelled', 'completed') then raise exception 'ORDER_NOT_OPEN'; end if;
  if exists (select 1 from public.order_payments where order_id = o.id and kind = p_kind) then
    raise exception 'PAYMENT_EXISTS';
  end if;
  insert into public.payment_reports(order_id, kind, amount, status)
    values (o.id, p_kind, p_amount, 'open') on conflict do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('inserted', n > 0);
end $$;

revoke all on function public.customer_choose_deposit(uuid, int) from public, anon, authenticated;
revoke all on function public.customer_report_transfer(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.customer_choose_deposit(uuid, int) to service_role;
grant execute on function public.customer_report_transfer(uuid, text, bigint) to service_role;
