-- Studio AI provider: which model company writes the posts for a shop ('gemini' free tier, or 'claude' pay per use).
-- The default is stored per shop in studio_workspaces.ai_provider; only an owner (Quản trị) may change it.
-- The write goes through a SECURITY DEFINER RPC with an empty search_path; authenticated gets no direct UPDATE.
-- Errors are plain codes (FORBIDDEN, INVALID_PROVIDER) that the front end turns into Vietnamese.
-- Rollback: docs/superpowers/plans/2026-12-16-studio-ai-provider-rollback.sql

alter table public.studio_workspaces
  add column ai_provider text not null default 'gemini' check (ai_provider in ('gemini', 'claude'));

create function public.set_studio_ai_provider(ws uuid, provider text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_shop_owner(ws) then raise exception 'FORBIDDEN'; end if;
  if provider is null or provider not in ('gemini', 'claude') then raise exception 'INVALID_PROVIDER'; end if;
  update public.studio_workspaces w set ai_provider = set_studio_ai_provider.provider where w.id = ws;
  return jsonb_build_object('ai_provider', provider);
end $$;

revoke execute on function public.set_studio_ai_provider(uuid, text) from public, anon;
grant execute on function public.set_studio_ai_provider(uuid, text) to authenticated, service_role;
