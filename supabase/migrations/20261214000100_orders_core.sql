-- Orders core: tables, RLS, ownership helpers, last-owner guard.
-- Membership comes from public.studio_members(workspace_id, user_id, role in owner/editor/viewer);
-- shops are public.studio_workspaces(id, name, state, revision). Only 'owner' members may read orders.
-- Every write goes through SECURITY INVOKER RPCs (later migration); authenticated has SELECT only.

-- ---------------------------------------------------------------- helpers
create function public.is_shop_owner(ws uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.studio_members m
    where m.workspace_id = ws and m.user_id = auth.uid() and m.role = 'owner'
  )
$$;

-- ---------------------------------------------------------------- tables
create table public.shop_settings (
  workspace_id uuid primary key references public.studio_workspaces(id) on delete cascade,
  shop_name text,
  shop_phone text,
  bank_id text,
  bank_number text,
  bank_owner text,
  deposit_policy text,
  default_deposit_pct int not null default 50 check (default_deposit_pct between 50 and 100),
  telegram_chat_id text,
  updated_at timestamptz not null default now()
);

create table public.fx_rates (
  code text primary key,
  vnd_per_unit numeric not null check (vnd_per_unit > 0),
  fetched_at timestamptz not null default now()
);

create table public.fx_overrides (
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  code text not null,
  vnd_per_unit numeric not null check (vnd_per_unit > 0),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, code)
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  order_code text not null,
  customer_name text,
  customer_phone text,
  eta text,
  notes text,
  policy text,
  currency text,
  exchange_rate numeric,
  rate_locked boolean not null default false,
  sale_price bigint,
  profit bigint,
  deposit_pct int check (deposit_pct between 50 and 100),
  vn_ship bigint,
  status text not null default 'pending' check (status in ('pending','deposited','completed','cancelled')),
  tracking_step int not null default 0 check (tracking_step between 0 and 4),
  customer_token text not null unique,
  version int not null default 1,
  legacy_id text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, order_code),
  unique (workspace_id, legacy_id)
);
create index orders_workspace_updated_idx on public.orders (workspace_id, updated_at desc);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  position int not null default 0,
  name text,
  variant text,
  qty int not null default 1 check (qty >= 1),
  unit_price numeric,
  ship_fee numeric,
  fee_type text,
  fee_val numeric,
  subtotal_vnd bigint,
  image_path text
);
create index order_items_order_idx on public.order_items (order_id);

create table public.order_tracking (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  leg text not null check (leg in ('cn','intl','vn')),
  code text,
  carrier text,
  note text
);
create index order_tracking_order_idx on public.order_tracking (order_id);

create table public.order_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text not null check (kind in ('deposit','settlement')),
  amount bigint not null check (amount > 0),
  confirmed_by uuid,
  confirmed_at timestamptz not null default now(),
  unique (order_id, kind)
);

create table public.payment_reports (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text not null check (kind in ('deposit','settlement')),
  amount bigint,
  status text not null default 'open' check (status in ('open','confirmed','dismissed')),
  created_at timestamptz not null default now()
);
create unique index payment_reports_one_open on public.payment_reports (order_id, kind) where status = 'open';
create index payment_reports_order_idx on public.payment_reports (order_id);

create table public.order_activity (
  id bigserial primary key,
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  order_id uuid references public.orders(id) on delete cascade,
  actor uuid,
  actor_label text,
  action text not null,
  detail jsonb,
  at timestamptz not null default now()
);
create index order_activity_order_idx on public.order_activity (order_id, at desc);
create index order_activity_ws_idx on public.order_activity (workspace_id, at desc);

-- ---------------------------------------------------------------- privileges + RLS
do $$
declare t text;
begin
  foreach t in array array['shop_settings','fx_rates','fx_overrides','orders','order_items',
                           'order_tracking','order_payments','payment_reports','order_activity'] loop
    execute format('revoke all on public.%I from anon, authenticated, public', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;
revoke all on sequence public.order_activity_id_seq from anon, authenticated, public;
grant all on sequence public.order_activity_id_seq to service_role;

create policy fx_rates_read on public.fx_rates for select to authenticated using (true);

create policy shop_settings_owner_read on public.shop_settings for select to authenticated
  using (public.is_shop_owner(workspace_id));
create policy fx_overrides_owner_read on public.fx_overrides for select to authenticated
  using (public.is_shop_owner(workspace_id));
create policy orders_owner_read on public.orders for select to authenticated
  using (public.is_shop_owner(workspace_id));
create policy order_activity_owner_read on public.order_activity for select to authenticated
  using (public.is_shop_owner(workspace_id));

create policy order_items_owner_read on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_items.order_id and public.is_shop_owner(o.workspace_id)));
create policy order_tracking_owner_read on public.order_tracking for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_tracking.order_id and public.is_shop_owner(o.workspace_id)));
create policy order_payments_owner_read on public.order_payments for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_payments.order_id and public.is_shop_owner(o.workspace_id)));
create policy payment_reports_owner_read on public.payment_reports for select to authenticated
  using (exists (select 1 from public.orders o where o.id = payment_reports.order_id and public.is_shop_owner(o.workspace_id)));

-- ---------------------------------------------------------------- functions
create function public.my_workspaces() returns table (workspace_id uuid, shop_name text)
language sql stable security definer set search_path = ''
as $$
  select m.workspace_id, s.shop_name
  from public.studio_members m
  left join public.shop_settings s on s.workspace_id = m.workspace_id
  where m.user_id = auth.uid() and m.role = 'owner'
$$;

-- Email of a user, only if the caller is that user or owns a workspace the user belongs to.
create function public.member_label(uid uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select u.email::text
  from auth.users u
  where u.id = uid
    and auth.uid() is not null
    and (
      u.id = auth.uid()
      or exists (
        select 1 from public.studio_members t
        join public.studio_members me on me.workspace_id = t.workspace_id
        where t.user_id = uid and me.user_id = auth.uid() and me.role = 'owner'
      )
    )
$$;

revoke execute on function public.is_shop_owner(uuid) from public, anon;
revoke execute on function public.my_workspaces() from public, anon;
revoke execute on function public.member_label(uuid) from public, anon;
grant execute on function public.is_shop_owner(uuid) to authenticated, service_role;
grant execute on function public.my_workspaces() to authenticated, service_role;
grant execute on function public.member_label(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- last-owner guard
create function public.studio_members_guard_last_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.role <> 'owner' then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE'
     and new.role = 'owner' and new.workspace_id = old.workspace_id and new.user_id = old.user_id then
    return new;
  end if;
  -- Serialize owner removals per workspace so two concurrent transactions cannot each
  -- see "another owner exists" and both commit. Locks OLD.workspace_id (also when an UPDATE moves it).
  -- If the workspace row is already gone (whole-workspace cascade) nothing is locked: allow the delete.
  perform 1 from public.studio_workspaces w where w.id = old.workspace_id for update;
  if tg_op = 'DELETE' and not found then
    return old;
  end if;
  if not exists (
    select 1 from public.studio_members m
    where m.workspace_id = old.workspace_id and m.role = 'owner' and m.user_id <> old.user_id
  ) then
    raise exception 'LAST_OWNER';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function public.studio_members_guard_last_owner() from public, anon, authenticated;

create trigger studio_members_last_owner_del before delete on public.studio_members
  for each row execute function public.studio_members_guard_last_owner();
create trigger studio_members_last_owner_upd before update of role, workspace_id, user_id on public.studio_members
  for each row execute function public.studio_members_guard_last_owner();
