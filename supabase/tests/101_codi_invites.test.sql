begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-0000-0000-000000000001','owner@example.test',now()),
 ('00000000-0000-0000-0000-000000000002','member@example.test',null);
insert into public.studio_workspaces(id,name) values ('00000000-0000-0000-0000-000000000003','Shop A');
insert into public.studio_members(workspace_id,user_id,role) values
 ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','owner');
do $$
declare
 ws uuid := '00000000-0000-0000-0000-000000000003';
 boss uuid := '00000000-0000-0000-0000-000000000001';
 person uuid := '00000000-0000-0000-0000-000000000002';
 code text;
 event jsonb := '{"user":{"email":"member@example.test"}}';
begin
 assert not has_table_privilege('authenticated','public.codi_invites','select');
 assert not has_function_privilege('anon','public.accept_codi_invite(text)','execute');
 assert not has_function_privilege('authenticated','public.codi_before_signup(jsonb)','execute');
 assert public.codi_before_signup(event) ? 'error';
 perform set_config('request.jwt.claim.sub',boss::text,true);
 set local role authenticated;
 begin perform public.issue_codi_invite(ws,'member@example.test','owner'); assert false;
 exception when insufficient_privilege then null; end;
 code:=public.issue_codi_invite(ws,'Member@example.test','editor');
 perform public.cancel_codi_invite(ws,'member@example.test');
 assert public.preview_codi_invite(code) is null;
 code:=public.issue_codi_invite(ws,'member@example.test','editor');
 reset role;
 update public.codi_invites set expires_at=now()-interval '1 minute';
 assert public.preview_codi_invite(code) is null;
 assert public.codi_before_signup(event) ? 'error';
 code:=public.issue_codi_invite(ws,'Member@example.test','editor');
 set local role supabase_auth_admin;
 assert public.codi_before_signup(event)='{}'::jsonb;
 reset role;
 set local role anon;
 assert public.preview_codi_invite(code)->>'role'='editor';
 reset role;
 set local role authenticated;
 begin perform public.accept_codi_invite(code); assert false;
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',person::text,true);
 begin perform public.accept_codi_invite(code); assert false;
 exception when insufficient_privilege then null; end;
 reset role;
 update auth.users set email_confirmed_at=now() where id=person;
 set local role authenticated;
 begin perform public.issue_codi_invite(ws,'other@example.test','viewer'); assert false;
 exception when insufficient_privilege then null; end;
 assert public.accept_codi_invite(code)=ws;
 begin perform public.accept_codi_invite(code); assert false;
 exception when insufficient_privilege then null; end;
 reset role;
 assert (select role='editor' from public.studio_members where user_id=person and workspace_id=ws);
end $$;
rollback;
