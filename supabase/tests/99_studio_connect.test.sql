begin;
do $$
declare t text; n int;
begin
  foreach t in array array['public.studio_connections','public.studio_oauth_pending'] loop
    if not (select relrowsecurity from pg_class where oid=t::regclass) or
       has_table_privilege('authenticated',t,'select,insert,update,delete,truncate') or
       has_table_privilege('anon',t,'select,insert,update,delete,truncate') or
       not has_table_privilege('service_role',t,'select') then raise exception 'Invalid privileges on %',t;
    end if;
  end loop;
  insert into public.studio_workspaces(id,name) values ('11111111-2222-3333-4444-555555555555','Meta test');
  insert into auth.users(id) values ('22222222-2222-3333-4444-555555555555');
  insert into public.studio_oauth_pending(workspace_id,user_id,state,channel,target)
    values ('11111111-2222-3333-4444-555555555555','22222222-2222-3333-4444-555555555555','33333333-2222-3333-4444-555555555555','FB','12345');
  set local role service_role;
  for i in 1..2 loop
    delete from public.studio_oauth_pending where state='33333333-2222-3333-4444-555555555555' and expires_at>now();
    get diagnostics n=row_count;
    if n<>2-i then raise exception 'Incorrect ticket claim'; end if;
  end loop;
end $$;
rollback;
