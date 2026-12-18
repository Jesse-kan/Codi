-- Studio multi-shop (GĐ3): a person can see the shops they belong to and create a new shop from the app.
-- ONLY ADDS two functions. No table or column changes, no existing row is touched.
-- create_my_shop() creates the new shop, the owner membership and its shop_settings row in one transaction.
-- Errors are plain codes (FORBIDDEN, SHOP_LIMIT, INVALID_NAME, NOT_AUTHENTICATED) that the front end turns into Vietnamese.
-- Rollback: docs/superpowers/plans/2026-12-18-studio-multi-shop-rollback.sql
-- NOT APPLIED: waiting for owner approval. Apply on staging only (supabase db push), never on production from here.

-- ---------------------------------------------------------------- my_studio_workspaces
-- The shops the caller is a member of, with the caller's role. Owners first, then by shop name.
create function public.my_studio_workspaces()
returns table (workspace_id uuid, shop_name text, role text)
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id,
         coalesce(nullif(btrim(s.shop_name), ''), w.name) as shop_name,
         m.role
    from public.studio_members m
    join public.studio_workspaces w on w.id = m.workspace_id
    left join public.shop_settings s on s.workspace_id = m.workspace_id
   where m.user_id = auth.uid()
   order by (m.role = 'owner') desc,
            coalesce(nullif(btrim(s.shop_name), ''), w.name),
            m.workspace_id;
$$;

revoke all on function public.my_studio_workspaces() from public, anon;
grant execute on function public.my_studio_workspaces() to authenticated, service_role;

-- ---------------------------------------------------------------- create_my_shop
-- Only a person who already owns a shop may create another one. Limit: SHOP_LIMIT owned shops per person.
-- The advisory lock stops two parallel calls from both passing the count check.
create function public.create_my_shop(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  nm text;
  owned int;
  ws uuid;
begin
  if uid is null then raise exception 'NOT_AUTHENTICATED'; end if;

  perform pg_advisory_xact_lock(hashtextextended('create_my_shop:' || uid::text, 0));

  if not exists (select 1 from public.studio_members m where m.user_id = uid and m.role = 'owner') then
    raise exception 'FORBIDDEN';
  end if;

  select count(*) into owned from public.studio_members m where m.user_id = uid and m.role = 'owner';
  if owned >= 10 then raise exception 'SHOP_LIMIT'; end if;

  -- Same cleaning as cleanShopName() in _shared/studio_shops.mjs: collapse whitespace, trim, 1 to 120 characters.
  nm := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  if nm = '' or length(nm) > 120 then raise exception 'INVALID_NAME'; end if;

  insert into public.studio_workspaces (name, state, revision)
  values (
    nm,
    jsonb_build_object('products', '[]'::jsonb, 'drafts', '[]'::jsonb, 'settings', jsonb_build_object('shopName', nm)),
    0
  )
  returning id into ws;

  insert into public.studio_members (workspace_id, user_id, role) values (ws, uid, 'owner');
  insert into public.shop_settings (workspace_id, shop_name) values (ws, nm);

  return jsonb_build_object('workspace_id', ws, 'shop_name', nm);
end;
$$;

revoke all on function public.create_my_shop(text) from public, anon;
grant execute on function public.create_my_shop(text) to authenticated, service_role;
