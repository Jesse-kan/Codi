-- Phase 3: daily counter for AI quick entry (cost guard). Additive only: one new table and two service-role functions.
-- The table is reachable only by the Edge Function (service role); owners never read or write it directly.

create table public.order_ai_usage (
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  day date not null,
  n integer not null default 0 check (n >= 0),
  primary key (workspace_id, day)
);
alter table public.order_ai_usage enable row level security;
alter table public.order_ai_usage force row level security;
revoke all on public.order_ai_usage from public, anon, authenticated;

-- Takes one use for today (Vietnam date). Returns the number of uses left after this one, or -1 when the limit is reached.
create function public.order_ai_take(p_workspace uuid, p_limit integer) returns integer
language plpgsql security definer set search_path = ''
as $$
declare used integer;
begin
  insert into public.order_ai_usage as u (workspace_id, day, n)
  values (p_workspace, public._today_vn(), 1)
  on conflict (workspace_id, day) do update set n = u.n + 1 where u.n < p_limit
  returning u.n into used;
  if used is null then return -1; end if;
  return p_limit - used;
end $$;

-- Gives one use back when the model call failed through no fault of the owner.
create function public.order_ai_refund(p_workspace uuid) returns void
language sql security definer set search_path = ''
as $$
  update public.order_ai_usage set n = n - 1
  where workspace_id = p_workspace and day = public._today_vn() and n > 0
$$;

revoke all on function public.order_ai_take(uuid, integer), public.order_ai_refund(uuid) from public, anon, authenticated;
grant execute on function public.order_ai_take(uuid, integer), public.order_ai_refund(uuid) to service_role;
