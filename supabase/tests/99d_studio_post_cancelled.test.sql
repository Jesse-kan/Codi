-- A cancelled post is never claimed for a reminder, but its new status still goes to Sheets.
begin;
insert into public.studio_workspaces(id, name) values ('00000000-0000-0000-0000-00000000d1d1', 'Cancel test');
insert into public.studio_posts(workspace_id, id, line, caption, channels, scheduled_at, retry_after, sheet_dirty, status)
values ('00000000-0000-0000-0000-00000000d1d1','gone','L','C','{IG}', now()-interval '1 hour', now()-interval '1 minute', true, 'Cancelled');
do $$
begin
  assert (select count(*) from public.studio_claim('00000000-0000-0000-0000-00000000d1d1','telegram')) = 0, 'no reminder';
  assert (select count(*) from public.studio_claim('00000000-0000-0000-0000-00000000d1d1','sheet')) = 1, 'sheet told';
  begin
    update public.studio_posts set status='Whatever' where id='gone';
    raise exception 'bad status accepted';
  exception when check_violation then null;
  end;
end $$;
rollback;
