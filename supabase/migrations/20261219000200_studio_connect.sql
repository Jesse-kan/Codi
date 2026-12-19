begin;
create table public.studio_oauth_pending (
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  state uuid not null unique,
  channel text not null check(channel in ('FB','IG','Threads')),
  target text not null,
  expires_at timestamptz not null default (now()+interval '10 minutes'),
  primary key(workspace_id,user_id)
);
create table public.studio_connections (
  workspace_id uuid not null references public.studio_workspaces(id) on delete cascade,
  channel text not null check(channel in ('FB','IG','Threads')),
  account_id text not null,
  name text not null,
  token_box text not null,
  verified_at timestamptz not null,
  expires_at timestamptz not null,
  primary key(workspace_id,channel,account_id)
);
alter table public.studio_oauth_pending enable row level security;
alter table public.studio_connections enable row level security;
revoke all on public.studio_oauth_pending,public.studio_connections from public,anon,authenticated;
grant select,insert,update,delete on public.studio_oauth_pending,public.studio_connections to service_role;
commit;
