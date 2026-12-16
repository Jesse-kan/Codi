-- Rollback for supabase/migrations/20261216000100_studio_members_access.sql.
-- Run by hand in the Supabase SQL Editor ONLY if you want to undo the feature.
-- It removes the access-request table and the six RPCs. It does NOT touch studio_members:
-- people already approved keep their role (remove them there if you want them gone).
-- After rolling back, also redeploy the previous studio-api and the previous Studio page.

begin;
drop function if exists public.remove_studio_member(uuid, uuid);
drop function if exists public.set_studio_member_role(uuid, uuid, text);
drop function if exists public.list_studio_members(uuid);
drop function if exists public.decide_studio_access(uuid, uuid, text, text);
drop function if exists public.list_studio_access(uuid);
drop function if exists public.request_studio_access(uuid);
drop table if exists public.studio_access_requests;
commit;
