-- Staging. Manual cash movements only. Never copy order payments into this table.
begin;
create table public.finance_entries (
  id uuid primary key,
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  booked_on date not null,
  category int not null check (category between 0 and 11),
  amount bigint not null check (amount between 1 and 9999999999),
  cost bigint not null check (cost between 0 and 9999999999 and (category = 0 or cost = 0)),
  note text not null check (length(note) <= 100),
  version int not null default 1,
  deleted_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid not null
);
create index finance_shop_date on public.finance_entries(workspace_id, booked_on) where deleted_at is null;
alter table public.finance_entries enable row level security;
alter table public.finance_entries force row level security;
revoke all on public.finance_entries from public, anon, authenticated;
grant select on public.finance_entries to authenticated;
create policy finance_owner on public.finance_entries for select to authenticated
  using (deleted_at is null and public.is_shop_owner(workspace_id));

-- Expected version zero means insert only. Callers retain the UUID across retries.
create function public.save_finance_entry(p_workspace uuid, p_id uuid, p_version int,
  p_day date, p_category int, p_amount bigint, p_cost bigint, p_note text, p_remove boolean)
returns int language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  if not public.is_shop_owner(p_workspace) then raise exception 'FORBIDDEN'; end if;
  if p_day is null or p_day not between date '2000-01-01' and (now() at time zone 'Asia/Ho_Chi_Minh')::date
     or p_remove is null then raise exception 'INVALID_ENTRY'; end if;
  if p_version = 0 and not p_remove then
    insert into public.finance_entries(id,workspace_id,booked_on,category,amount,cost,note,updated_by)
      values(p_id,p_workspace,p_day,p_category,p_amount,p_cost,btrim(p_note),auth.uid())
      on conflict (id) do nothing returning version into v;
  elsif p_remove then
    update public.finance_entries set deleted_at=now(),updated_at=now(),updated_by=auth.uid(),version=version+1
      where workspace_id=p_workspace and id=p_id and version=p_version and deleted_at is null returning version into v;
  else
    update public.finance_entries set booked_on=p_day, category=p_category, amount=p_amount, cost=p_cost,
      note=btrim(p_note), updated_at=now(), updated_by=auth.uid(), version=version+1
      where workspace_id=p_workspace and id=p_id and version=p_version and deleted_at is null returning version into v;
  end if;
  if v is null then raise exception 'ENTRY_CONFLICT'; end if;
  return v;
end $$;

-- Return one consistent snapshot without the row limit of separate REST queries.
create function public.finance_report(p_workspace uuid, p_start date, p_end date)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  lo timestamptz := p_start::timestamp at time zone 'Asia/Ho_Chi_Minh';
  hi timestamptz := (p_end+1)::timestamp at time zone 'Asia/Ho_Chi_Minh';
begin
  if not public.is_shop_owner(p_workspace) then raise exception 'FORBIDDEN'; end if;
  if lo is null or hi is null or lo>=hi or p_end-p_start>365 then raise exception 'INVALID_PERIOD'; end if;
  return (
    with completed as (
      select o.id, o.order_code, o.customer_name, o.sale_price, o.profit,
        coalesce(a.finished,o.created_at) as finished, a.finished is null as estimated
      from public.orders o
      left join lateral (
        select min(at) finished from public.order_activity
        where order_id=o.id and workspace_id=p_workspace and action='completed'
      ) a on true
      where o.workspace_id=p_workspace and o.status='completed'
    )
    select jsonb_build_object(
      'sales',coalesce((select jsonb_agg(jsonb_build_object(
        'date',(finished at time zone 'Asia/Ho_Chi_Minh')::date,'id',id,'name',order_code,
        'desc',customer_name,'total',sale_price,'cost',sale_price-profit,'estimated',estimated
      ) order by finished desc) from completed where finished>=lo and finished<hi),'[]'),
      'payments',coalesce((select jsonb_agg(jsonb_build_object(
        'date',(p.confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date,'id',o.id,
        'name',o.order_code,'desc',o.customer_name,'kind',p.kind,'amount',p.amount,
        'imported',o.legacy_id is not null
      ) order by p.confirmed_at desc) from public.order_payments p join public.orders o on o.id=p.order_id
        where o.workspace_id=p_workspace and p.confirmed_at>=lo and p.confirmed_at<hi),'[]'),
      'journal',coalesce((select jsonb_agg(jsonb_build_object(
        'date',booked_on,'id',id,'version',version,'c',category,'value',amount,'cost',cost,'note',note
      ) order by booked_on desc,updated_at desc) from public.finance_entries
        where workspace_id=p_workspace and deleted_at is null and booked_on between p_start and p_end),'[]')
    )
  );
end $$;

-- Share only the public shop label and CNY quote with Studio members, never bank details.
create function public.studio_pricing(p_workspace uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name',w.shop_name,'rate',coalesce(f.vnd_per_unit,r.vnd_per_unit))
    from public.my_studio_workspaces() w
    left join public.fx_overrides f on f.workspace_id=w.workspace_id and f.code='CNY'
    left join public.fx_rates r on r.code='CNY'
    where w.workspace_id=p_workspace
$$;
revoke all on function public.save_finance_entry(uuid,uuid,int,date,int,bigint,bigint,text,boolean),
  public.finance_report(uuid,date,date), public.studio_pricing(uuid) from public, anon, authenticated;
grant execute on function public.save_finance_entry(uuid,uuid,int,date,int,bigint,bigint,text,boolean),
  public.finance_report(uuid,date,date), public.studio_pricing(uuid) to authenticated;
commit;
