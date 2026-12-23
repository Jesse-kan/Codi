-- Auto-posting to Facebook, Instagram and Threads.
-- auto_accounts maps a channel to the one account the owner approved for this post, e.g. {"FB":"123"}. Empty = remind only,
-- so every existing post keeps working as before.
-- Rollback: run the studio_claim definition in 20261223000100, then drop studio_publish_claim, studio_publications and the column.
begin;
alter table public.studio_posts add column if not exists auto_accounts jsonb not null default '{}'::jsonb
  check (jsonb_typeof(auto_accounts) = 'object');

-- One row per post and channel. 'published' and 'unknown' are never sent again. 'container' and 'failed' only count for the
-- post revision they were made for, so an edited post starts afresh.
create table if not exists public.studio_publications (
  workspace_id uuid not null,
  post_id text not null,
  channel text not null check (channel in ('FB','IG','Threads')),
  account_id text not null,
  revision integer not null,
  state text not null check (state in ('container','publishing','published','failed','unknown')),
  container_id text,
  remote_id text,
  permalink text,
  error text,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, post_id, channel),
  foreign key (workspace_id, post_id) references public.studio_posts(workspace_id, id) on delete cascade
);
alter table public.studio_publications enable row level security;
revoke all on public.studio_publications from public, anon, authenticated;
grant select, insert, update, delete on public.studio_publications to service_role;

create or replace function public.studio_auto_pending(p public.studio_posts) returns boolean
 language sql stable set search_path to ''
as $$
  select exists (select 1 from jsonb_object_keys(p.auto_accounts) c where not exists (
    select 1 from public.studio_publications r
    where r.workspace_id=p.workspace_id and r.post_id=p.id and r.channel=c
      and (r.state in ('published','unknown') or (r.state='failed' and r.revision=p.revision))));
$$;

-- Due posts of every shop that still have a channel to post to. An expired lease means a run died: take the post again to finish it.
create or replace function public.studio_publish_claim() returns setof public.studio_posts
 language plpgsql set search_path to ''
as $$
begin
  return query with due as (
    select p.workspace_id, p.id from public.studio_posts p
    where p.status='Scheduled' and p.scheduled_at <= now() and p.auto_accounts <> '{}'::jsonb and p.sending_since is null
      and (p.lease_until is null or p.lease_until < now())
      and (p.lease_until is not null or public.studio_auto_pending(p))
    order by p.scheduled_at limit 5 for update skip locked
  )
  update public.studio_posts p set lease_until=now()+interval '5 minutes'
  from due where p.workspace_id=due.workspace_id and p.id=due.id returning p.*;
end;
$$;
revoke all on function public.studio_auto_pending(public.studio_posts), public.studio_publish_claim() from public, anon, authenticated;
grant execute on function public.studio_auto_pending(public.studio_posts), public.studio_publish_claim() to service_role;

-- Same body as 20261223000100, plus: the reminder waits until every auto channel has a result. After 2 hours it goes out anyway,
-- so a broken publisher can never silence it.
create or replace function public.studio_claim(shop uuid, job text)
 returns setof public.studio_posts
 language plpgsql
 set search_path to ''
as $function$
begin
  if job not in ('sheet', 'telegram') then raise exception 'Invalid job'; end if;
  perform 1 from public.studio_workspaces where id=shop for update;

  update public.studio_posts set status='DeliveryUnknown', sending_since=null, lease_until=null,
    sheet_dirty=true, retry_after=now(), last_error='Không xác nhận được Telegram đã nhận tin'
  where workspace_id=shop and status='Scheduled' and sending_since < now() - interval '5 minutes';

  return query with candidates as (
    select p.workspace_id, p.id from public.studio_posts p
    where p.workspace_id=shop and (p.lease_until is null or p.lease_until < now()) and p.retry_after <= now()
      and p.sending_since is null
      and ((job='sheet' and p.sheet_dirty and not exists (
          select 1 from public.studio_posts pending where pending.workspace_id=shop
            and pending.sheet_dirty and pending.sending_since is null and pending.lease_until >= now()
        ))
        or (job='telegram' and p.status='Scheduled' and p.scheduled_at <= now()
          and (p.scheduled_at < now() - interval '2 hours' or not public.studio_auto_pending(p))))
    order by case when job='sheet' then p.retry_after else p.scheduled_at end, p.scheduled_at limit 5 for update skip locked
  )
  update public.studio_posts p set lease_until=now()+interval '5 minutes',
    sending_since=case when job='telegram' then now() else null end
  from candidates c where p.workspace_id=c.workspace_id and p.id=c.id returning p.*;
end;
$function$;
commit;
notify pgrst, 'reload schema';
