-- Which post brought an order, and which wardrobe product each order line is. Additive only.
-- The link is owner bookkeeping, not money: it can be set or corrected after payment and after completion.
-- Post ids are not a foreign key (posts are keyed by workspace + id); _apply_order_source checks the workspace.
alter table public.orders
  add column source_kind text,        -- null = not recorded yet, 'post' = a CODI post, 'other' = not from a post
  add column source_post_id text,
  add column source_channel text,
  add constraint orders_source_check check (
    (source_kind is null and source_post_id is null and source_channel is null)
    or (source_kind = 'post' and source_post_id is not null and (source_channel is null or source_channel in ('FB', 'IG', 'Threads')))
    or (source_kind = 'other' and source_post_id is null and source_channel is null));
alter table public.order_items add column product_id text;
create index orders_source_idx on public.orders (workspace_id, source_post_id) where source_post_id is not null;

-- p_source: {kind: null|'post'|'other', post_id, channel, products: [product id or null, by item position]}
create function public._apply_order_source(p_order uuid, p_source jsonb) returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare ws uuid; k text := p_source->>'kind'; pid text := p_source->>'post_id'; ch text := p_source->>'channel';
begin
  if p_source is null or jsonb_typeof(p_source) <> 'object' then raise exception 'INVALID_SOURCE'; end if;
  if k is distinct from 'post' and (pid is not null or ch is not null) then raise exception 'INVALID_SOURCE'; end if;
  if k is not null and k not in ('post', 'other') then raise exception 'INVALID_SOURCE'; end if;
  if ch is not null and ch not in ('FB', 'IG', 'Threads') then raise exception 'INVALID_SOURCE'; end if;
  select workspace_id into ws from public.orders where id = p_order;
  if k = 'post' and not exists (select 1 from public.studio_posts where workspace_id = ws and id = pid) then
    raise exception 'INVALID_SOURCE';
  end if;
  update public.orders set source_kind = k, source_post_id = pid, source_channel = ch where id = p_order;
  if p_source ? 'products' then
    if jsonb_typeof(p_source->'products') <> 'array' or exists (
      select 1 from jsonb_array_elements(p_source->'products') v
      where jsonb_typeof(v) not in ('string', 'null') or (v #>> '{}') !~ '^[A-Za-z0-9_-]{1,100}$') then
      raise exception 'INVALID_SOURCE';
    end if;
    update public.order_items i set product_id = p_source->'products'->>i.position where i.order_id = p_order;
  end if;
end $$;
revoke all on function public._apply_order_source(uuid, jsonb) from public, anon, authenticated;

-- Body identical to 20261214000410 plus the last block: save_order carries the source in the same transaction.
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
      -- image paths: <workspace>/<one or more clean segments> (no '.', '..', empty or backslash segments), or absent
      if nullif(it->>'image_path', '') is not null
         and it->>'image_path' !~ ('^' || ws::text || '/([A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$') then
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
  if p_payload ? 'source' then
    perform public._apply_order_source(p_order, p_payload->'source');
  end if;
end $$;
revoke all on function public._replace_children(uuid, jsonb) from public, anon, authenticated;

-- For orders save_order no longer accepts (completed or cancelled).
create function public.set_order_source(p_order uuid, p_expected_version int, p_source jsonb) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare o public.orders;
begin
  o := public._lock_order(p_order, p_expected_version);
  perform public._apply_order_source(o.id, p_source);
  perform public._bump(o.id);
  perform public._log_activity(o.workspace_id, o.id, 'source_set', jsonb_build_object('kind', p_source->>'kind', 'post_id', p_source->>'post_id'));
  return public._order_json(o.id);
end $$;
revoke all on function public.set_order_source(uuid, int, jsonb) from public, anon;
grant execute on function public.set_order_source(uuid, int, jsonb) to authenticated;

create function public._studio_products(p_workspace uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x->>'id', 'name', x->>'name', 'line', x->>'line') order by n), '[]'::jsonb)
  from public.studio_workspaces w,
       jsonb_array_elements(case when jsonb_typeof(w.state->'products') = 'array' then w.state->'products' else '[]'::jsonb end) with ordinality t(x, n)
  where w.id = p_workspace
$$;
revoke all on function public._studio_products(uuid) from public, anon, authenticated;

create function public._studio_post_brief(p public.studio_posts) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'line', p.line, 'caption', left(p.caption, 160), 'channels', to_jsonb(p.channels),
    'at', p.scheduled_at, 'status', p.status, 'product_ids', to_jsonb(p.product_ids))
$$;
revoke all on function public._studio_post_brief(public.studio_posts) from public, anon, authenticated;

-- Choices for the order form: posts already out (latest 100, plus the one the order already points at) and wardrobe products.
create function public.order_source_options(p_workspace uuid, p_keep text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_shop_owner(p_workspace) then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object('products', public._studio_products(p_workspace), 'posts', coalesce((
    select jsonb_agg(public._studio_post_brief(s) order by s.scheduled_at desc) from public.studio_posts s
    where s.workspace_id = p_workspace and (s.id = p_keep or s.id in (
      select l.id from public.studio_posts l
      where l.workspace_id = p_workspace and l.status in ('Sent', 'Published', 'DeliveryUnknown') and l.scheduled_at <= now()
      order by l.scheduled_at desc limit 100))), '[]'::jsonb));
end $$;
revoke all on function public.order_source_options(uuid, text) from public, anon;
grant execute on function public.order_source_options(uuid, text) to authenticated;

-- Facts for the results screen: orders placed in the period, posts out in the period or credited by those orders.
create function public.post_results(p_workspace uuid, p_start date, p_end date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_shop_owner(p_workspace) then raise exception 'FORBIDDEN'; end if;
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 365 then raise exception 'INVALID_PERIOD'; end if;
  return (
    with o as (
      select * from public.orders where workspace_id = p_workspace and ordered_at between p_start and p_end
    )
    select jsonb_build_object(
      'products', public._studio_products(p_workspace),
      'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'code', o.order_code, 'status', o.status, 'total', o.sale_price, 'profit', o.profit, 'rate', o.exchange_rate,
        'kind', o.source_kind, 'post_id', o.source_post_id, 'channel', o.source_channel, 'date', o.ordered_at,
        'items', coalesce((select jsonb_agg(jsonb_build_object(
          'product_id', i.product_id, 'name', i.name, 'qty', i.qty, 'total', i.subtotal_vnd,
          'unit_price', i.unit_price, 'ship_fee', i.ship_fee, 'fee_type', i.fee_type, 'fee_val', i.fee_val) order by i.position)
          from public.order_items i where i.order_id = o.id), '[]'::jsonb)) order by o.ordered_at desc, o.created_at desc) from o), '[]'::jsonb),
      'posts', coalesce((select jsonb_agg(public._studio_post_brief(s) || jsonb_build_object('links', coalesce((
          select jsonb_object_agg(b.channel, b.permalink) from public.studio_publications b
          where b.workspace_id = s.workspace_id and b.post_id = s.id and b.permalink is not null), '{}'::jsonb)) order by s.scheduled_at desc)
        from public.studio_posts s where s.workspace_id = p_workspace and (
          s.id in (select source_post_id from o where source_post_id is not null)
          or (s.status in ('Sent', 'Published', 'DeliveryUnknown') and s.scheduled_at <= now()
              and (s.scheduled_at at time zone 'Asia/Ho_Chi_Minh')::date between p_start and p_end))), '[]'::jsonb)));
end $$;
revoke all on function public.post_results(uuid, date, date) from public, anon;
grant execute on function public.post_results(uuid, date, date) to authenticated;
