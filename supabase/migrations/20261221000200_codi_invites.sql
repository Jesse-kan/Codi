-- Rollback: docs/superpowers/plans/2026-12-21-auth-rollback.sql
-- Enable Confirm email and the Before User Created hook before releasing registration.
begin;
create table public.codi_invites (
 workspace_id uuid references public.studio_workspaces(id) on delete cascade not null,
 email text not null,
 role text not null check (role in ('editor','viewer')),
 issuer uuid not null references auth.users(id) on delete cascade,
 digest bytea not null unique,
 expires_at timestamptz not null,
 primary key (workspace_id,email)
);
alter table public.codi_invites enable row level security;
alter table public.codi_invites force row level security;
revoke all on public.codi_invites from public,anon,authenticated;

create function public.issue_codi_invite(ws uuid,recipient text,member_role text) returns text
language plpgsql security definer set search_path='' as $$
declare
 em text:=lower(trim(recipient));
 ticket text:=encode(extensions.gen_random_bytes(16),'hex');
begin
 if not coalesce(public.is_shop_owner(ws),false) or member_role is null or member_role not in ('editor','viewer')
   or em is null or length(em)>254 or em !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
 then raise insufficient_privilege; end if;
 insert into public.codi_invites values(ws,em,member_role,auth.uid(),sha256(convert_to(ticket,'UTF8')),now()+interval '24 hours')
 on conflict (workspace_id,email) do update set
   role=excluded.role,issuer=excluded.issuer,digest=excluded.digest,expires_at=excluded.expires_at;
 return ticket;
end $$;

create function public.cancel_codi_invite(ws uuid,recipient text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(public.is_shop_owner(ws),false) then raise insufficient_privilege; end if;
 delete from public.codi_invites where workspace_id=ws and email=lower(trim(recipient));
 return found;
end $$;

create function public.preview_codi_invite(ticket text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('shop',coalesce(nullif(trim(s.shop_name),''),w.name),'email',i.email,'role',i.role)
 from public.codi_invites i join public.studio_workspaces w on w.id=i.workspace_id
 left join public.shop_settings s on s.workspace_id=w.id
 join public.studio_members m on m.workspace_id=i.workspace_id and m.user_id=i.issuer and m.role='owner'
 where i.digest=sha256(convert_to(ticket,'UTF8')) and i.expires_at>now()
$$;

create function public.accept_codi_invite(ticket text) returns uuid
language plpgsql security definer set search_path='' as $$
declare i public.codi_invites;
begin
 delete from public.codi_invites t using auth.users u, public.studio_members m
 where t.digest=sha256(convert_to(ticket,'UTF8')) and t.expires_at>now()
   and u.id=auth.uid() and lower(u.email)=t.email and u.email_confirmed_at is not null
   and m.workspace_id=t.workspace_id and m.user_id=t.issuer and m.role='owner'
 returning t.* into i;
 if not found then raise insufficient_privilege; end if;
 -- An existing membership is never overwritten, including a prior admin role.
 insert into public.studio_members(workspace_id,user_id,role) values(i.workspace_id,auth.uid(),i.role)
 on conflict (workspace_id,user_id) do nothing;
 return i.workspace_id;
end $$;

-- Supabase Auth calls this for new identities, including first Google login.
create function public.codi_before_signup(event jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when exists (
   select 1 from public.codi_invites i join public.studio_members m on
   m.workspace_id=i.workspace_id and m.user_id=i.issuer and m.role='owner'
   where i.email=lower(trim(event->'user'->>'email')) and i.expires_at>now()
 ) then '{}'::jsonb else '{"error":{"http_code":403,"message":"INVITE_REQUIRED"}}'::jsonb end
$$;
revoke all on function public.issue_codi_invite(uuid,text,text), public.cancel_codi_invite(uuid,text),
 public.preview_codi_invite(text), public.accept_codi_invite(text), public.codi_before_signup(jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.issue_codi_invite(uuid,text,text), public.cancel_codi_invite(uuid,text),
 public.preview_codi_invite(text), public.accept_codi_invite(text) to authenticated;
grant execute on function public.preview_codi_invite(text) to anon;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.codi_before_signup(jsonb) to supabase_auth_admin;
commit;
