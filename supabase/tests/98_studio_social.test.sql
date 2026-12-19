begin;
do $$
declare shop uuid;
begin
  insert into public.studio_workspaces(name) values('Shop A') returning id into shop;
  insert into public.studio_posts(workspace_id,id,line,caption,channels,scheduled_at)
    values(shop,'legacy','x','x',array['IG'],now());
  if (select destinations from public.studio_posts where workspace_id=shop and id='legacy') is distinct from '[]'::jsonb
    then raise exception 'Legacy posts must have no targets'; end if;
  if has_column_privilege('authenticated','public.studio_posts','destinations','UPDATE')
     or has_column_privilege('anon','public.studio_posts','destinations','SELECT')
    then raise exception 'Browser role can bypass studio-api'; end if;
  begin
    update public.studio_posts set destinations='{}' where workspace_id=shop;
    raise exception 'Expected array validation';
  exception when check_violation then null;
  end;
end $$;
rollback;
