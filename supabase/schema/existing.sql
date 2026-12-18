-- Reconstructed read-only from staging eacmockbnbtamfsxrmmc via Management API (pg_catalog/information_schema).
-- Reference reconstruction of the staging public schema; the local test harness (scripts/test-db.sh) loads it into a throwaway Postgres. Do not run it against staging. Extensions in use: pgcrypto, uuid-ossp, supabase_vault, pg_stat_statements (no pg_net, no pg_cron).

create table public.studio_workspaces (
  id uuid not null default gen_random_uuid(),
  name text not null,
  state jsonb,
  revision integer not null default 0,
  constraint studio_workspaces_pkey PRIMARY KEY (id)
);
alter table public.studio_workspaces enable row level security;

create table public.studio_members (
  workspace_id uuid not null,
  user_id uuid not null,
  role text not null,
  constraint studio_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'editor'::text, 'viewer'::text]))),
  constraint studio_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  constraint studio_members_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.studio_workspaces(id) ON DELETE CASCADE,
  constraint studio_members_pkey PRIMARY KEY (workspace_id, user_id)
);
alter table public.studio_members enable row level security;

create table public.studio_posts (
  workspace_id uuid not null,
  id text not null,
  line text not null,
  caption text not null,
  channels text[] not null,
  product_ids text[] not null default '{}'::text[],
  image_path text,
  scheduled_at timestamptz not null,
  status text not null default 'Scheduled'::text,
  revision integer not null default 0,
  sheet_dirty boolean not null default true,
  retry_after timestamptz not null default now(),
  sending_since timestamptz,
  lease_until timestamptz,
  last_error text,
  constraint studio_posts_id_check CHECK ((id ~ '^[A-Za-z0-9_-]{1,100}$'::text)),
  constraint studio_posts_status_check CHECK ((status = ANY (ARRAY['Scheduled'::text, 'Sent'::text, 'Published'::text, 'DeliveryUnknown'::text]))),
  constraint studio_posts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.studio_workspaces(id) ON DELETE CASCADE,
  constraint studio_posts_pkey PRIMARY KEY (workspace_id, id)
);
alter table public.studio_posts enable row level security;
CREATE INDEX studio_posts_work_queue ON public.studio_posts USING btree (retry_after, scheduled_at);

create table public.studio_inbox (
  workspace_id uuid not null,
  id text not null,
  draft jsonb not null,
  imported_at timestamptz,
  created_at timestamptz not null default now(),
  constraint studio_inbox_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.studio_workspaces(id) ON DELETE CASCADE,
  constraint studio_inbox_pkey PRIMARY KEY (workspace_id, id)
);
alter table public.studio_inbox enable row level security;

-- grants: authenticated has SELECT on studio_members only; service_role has ALL on all four tables.
-- Local auth_stub grants ALL to new tables. Restore the existing tables' actual baseline first.
revoke all on public.studio_members, public.studio_workspaces, public.studio_posts, public.studio_inbox
  from anon, authenticated;
grant select on public.studio_members to authenticated;

-- RLS policies
create policy studio_image_read on storage.objects as permissive for select to authenticated
  using (((bucket_id = 'studio-images'::text) AND (EXISTS ( SELECT 1
   FROM studio_members m
  WHERE ((m.user_id = auth.uid()) AND ((m.workspace_id)::text = (storage.foldername(objects.name))[1]))))));

create policy studio_image_write on storage.objects as permissive for insert to authenticated
  with check (((bucket_id = 'studio-images'::text) AND (EXISTS ( SELECT 1
   FROM studio_members m
  WHERE ((m.user_id = auth.uid()) AND (m.role = ANY (ARRAY['owner'::text, 'editor'::text])) AND ((m.workspace_id)::text = (storage.foldername(objects.name))[1]))))));

create policy studio_member_self_read on public.studio_members as permissive for select to authenticated
  using ((user_id = auth.uid()));

-- Functions (service_role EXECUTE only; SECURITY INVOKER)
CREATE OR REPLACE FUNCTION public.studio_claim(shop uuid, job text)
 RETURNS SETOF studio_posts
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
        or (job='telegram' and not p.sheet_dirty and p.status='Scheduled' and p.scheduled_at <= now()))
    order by p.scheduled_at limit (case when job='sheet' then 1 else 5 end) for update skip locked
  )
  update public.studio_posts p set lease_until=now()+interval '5 minutes',
    sending_since=case when job='telegram' then now() else null end
  from candidates c where p.workspace_id=c.workspace_id and p.id=c.id returning p.*;
end;
$function$;

CREATE OR REPLACE FUNCTION public.studio_save_workspace(shop uuid, expected integer, snapshot jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare version integer;
begin
  update public.studio_workspaces set state=snapshot, revision=revision+1
  where id=shop and revision=expected returning revision into version;
  if version is null then return null; end if;
  update public.studio_inbox i set imported_at=now()
  where i.workspace_id=shop and i.imported_at is null and (
    exists (select 1 from jsonb_array_elements(snapshot->'drafts') as d where d->>'id'='javis_'||i.id)
    or exists (select 1 from public.studio_posts p where p.workspace_id=shop and p.id='javis_'||i.id)
  );
  return version;
end;
$function$;

-- Storage bucket
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types) values ('studio-images','studio-images',false,5242880,array['image/jpeg', 'image/png', 'image/webp']) on conflict (id) do nothing;
