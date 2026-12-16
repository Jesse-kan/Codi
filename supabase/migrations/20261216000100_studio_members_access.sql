-- Studio members: self-service access requests, owner approval, roles.
-- Anyone with a Supabase account may ask to join the shop; only an owner (Quản trị) decides.
-- Every write goes through SECURITY DEFINER RPCs with an empty search_path; authenticated has SELECT only.
-- Errors are plain codes (FORBIDDEN, NOT_FOUND, ...) that the front end turns into Vietnamese.
-- Rollback: docs/superpowers/plans/2026-12-16-studio-members-rollback.sql

create table public.studio_access_requests (
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  role_granted text check (role_granted in ('owner', 'editor', 'viewer')),
  primary key (workspace_id, user_id)
);
create index studio_access_requests_pending_idx on public.studio_access_requests (workspace_id, requested_at)
  where status = 'pending';

revoke all on public.studio_access_requests from anon, authenticated, public;
grant select on public.studio_access_requests to authenticated;
grant all on public.studio_access_requests to service_role;
alter table public.studio_access_requests enable row level security;
alter table public.studio_access_requests force row level security;

create policy studio_access_self_read on public.studio_access_requests for select to authenticated
  using (user_id = auth.uid());
create policy studio_access_owner_read on public.studio_access_requests for select to authenticated
  using (public.is_shop_owner(workspace_id));

-- ---------------------------------------------------------------- request_studio_access
-- The caller asks to join `ws`. The email comes from auth.users, never from the client.
-- Existing members get their membership back; a rejected request stays rejected.
create function public.request_studio_access(ws uuid) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  r text;
  em text;
  st text;
begin
  if uid is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if ws is null or not exists (select 1 from public.studio_workspaces w where w.id = ws) then
    raise exception 'NOT_FOUND';
  end if;

  select m.role into r from public.studio_members m where m.workspace_id = ws and m.user_id = uid;
  if found then
    return jsonb_build_object('status', 'member', 'role', r);
  end if;

  select a.status into st from public.studio_access_requests a where a.workspace_id = ws and a.user_id = uid;
  if not found then
    -- Cap the queue so a flood of throw-away sign-ups cannot bury the real request.
    if (select count(*) from public.studio_access_requests a where a.workspace_id = ws and a.status = 'pending') >= 50 then
      raise exception 'TOO_MANY_PENDING';
    end if;
    select u.email::text into em from auth.users u where u.id = uid;
    insert into public.studio_access_requests(workspace_id, user_id, email, status)
      values (ws, uid, em, 'pending')
      on conflict (workspace_id, user_id) do nothing;
    return jsonb_build_object('status', 'pending');
  end if;

  if st = 'approved' then
    -- Approved earlier but no longer a member (removed by SQL): ask again.
    update public.studio_access_requests a
      set status = 'pending', requested_at = now(), decided_by = null, decided_at = null, role_granted = null
      where a.workspace_id = ws and a.user_id = uid;
    return jsonb_build_object('status', 'pending');
  end if;
  return jsonb_build_object('status', st);
end $$;

-- ---------------------------------------------------------------- list_studio_access
create function public.list_studio_access(ws uuid)
returns table (user_id uuid, email text, requested_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  return query
    select a.user_id, a.email, a.requested_at
    from public.studio_access_requests a
    where a.workspace_id = ws and a.status = 'pending'
    order by a.requested_at;
end $$;

-- ---------------------------------------------------------------- decide_studio_access
create function public.decide_studio_access(ws uuid, uid uuid, decision text, role text default null) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  a public.studio_access_requests;
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  if decision is null or decision not in ('approve', 'reject') then raise exception 'INVALID_DECISION'; end if;
  if decision = 'approve' and (role is null or role not in ('owner', 'editor', 'viewer')) then
    raise exception 'INVALID_ROLE';
  end if;

  select * into a from public.studio_access_requests r
    where r.workspace_id = ws and r.user_id = uid for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'pending' then raise exception 'ALREADY_DECIDED'; end if;

  if decision = 'approve' then
    insert into public.studio_members(workspace_id, user_id, role) values (ws, uid, role)
      on conflict (workspace_id, user_id) do nothing;
    update public.studio_access_requests r
      set status = 'approved', decided_by = auth.uid(), decided_at = now(), role_granted = role
      where r.workspace_id = ws and r.user_id = uid;
    return jsonb_build_object('status', 'approved', 'role', role);
  end if;

  update public.studio_access_requests r
    set status = 'rejected', decided_by = auth.uid(), decided_at = now(), role_granted = null
    where r.workspace_id = ws and r.user_id = uid;
  return jsonb_build_object('status', 'rejected');
end $$;

-- ---------------------------------------------------------------- list_studio_members
create function public.list_studio_members(ws uuid)
returns table (user_id uuid, email text, role text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  return query
    select m.user_id, u.email::text, m.role
    from public.studio_members m
    left join auth.users u on u.id = m.user_id
    where m.workspace_id = ws
    order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, u.email;
end $$;

-- ---------------------------------------------------------------- set_studio_member_role
-- The last-owner trigger raises LAST_OWNER when the only Quản trị would be demoted.
create function public.set_studio_member_role(ws uuid, uid uuid, role text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  if role is null or role not in ('owner', 'editor', 'viewer') then raise exception 'INVALID_ROLE'; end if;
  perform 1 from public.studio_members m where m.workspace_id = ws and m.user_id = uid;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.studio_members m set role = set_studio_member_role.role
    where m.workspace_id = ws and m.user_id = uid;
  return jsonb_build_object('role', role);
end $$;

-- ---------------------------------------------------------------- remove_studio_member
-- A removed person is marked rejected, so they cannot re-queue themselves; an owner can reverse it in SQL.
create function public.remove_studio_member(ws uuid, uid uuid) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  perform 1 from public.studio_members m where m.workspace_id = ws and m.user_id = uid;
  if not found then raise exception 'NOT_FOUND'; end if;
  delete from public.studio_members m where m.workspace_id = ws and m.user_id = uid;
  update public.studio_access_requests r
    set status = 'rejected', decided_by = auth.uid(), decided_at = now(), role_granted = null
    where r.workspace_id = ws and r.user_id = uid;
  return jsonb_build_object('removed', true);
end $$;

-- ---------------------------------------------------------------- privileges
revoke execute on function public.request_studio_access(uuid) from public, anon;
revoke execute on function public.list_studio_access(uuid) from public, anon;
revoke execute on function public.decide_studio_access(uuid, uuid, text, text) from public, anon;
revoke execute on function public.list_studio_members(uuid) from public, anon;
revoke execute on function public.set_studio_member_role(uuid, uuid, text) from public, anon;
revoke execute on function public.remove_studio_member(uuid, uuid) from public, anon;
grant execute on function public.request_studio_access(uuid) to authenticated, service_role;
grant execute on function public.list_studio_access(uuid) to authenticated, service_role;
grant execute on function public.decide_studio_access(uuid, uuid, text, text) to authenticated, service_role;
grant execute on function public.list_studio_members(uuid) to authenticated, service_role;
grant execute on function public.set_studio_member_role(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.remove_studio_member(uuid, uuid) to authenticated, service_role;
