-- Undo 20261224000100_order_source.sql. Loses the recorded order sources; orders, items and money stay.
-- Put the previous web page back first: the new page reads the columns dropped here.
begin;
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
end $$;
drop function public.post_results(uuid, date, date);
drop function public.order_source_options(uuid, text);
drop function public._studio_post_brief(public.studio_posts);
drop function public._studio_products(uuid);
drop function public.set_order_source(uuid, int, jsonb);
drop function public._apply_order_source(uuid, jsonb);
drop index public.orders_source_idx;
alter table public.order_items drop column product_id;
alter table public.orders drop constraint orders_source_check, drop column source_kind, drop column source_post_id, drop column source_channel;
commit;
