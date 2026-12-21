-- Disable the Before User Created hook and close signup first. Outstanding invite codes are invalidated.
begin;
drop function if exists public.codi_before_signup(jsonb),public.accept_codi_invite(text),
 public.preview_codi_invite(text),public.cancel_codi_invite(uuid,text),public.issue_codi_invite(uuid,text,text);
drop table if exists public.codi_invites;
commit;
