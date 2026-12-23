-- Sheets failing must not hide a due post from Telegram, and a failing post must not block the next ones.
begin;
insert into public.studio_workspaces(id, name) values ('00000000-0000-0000-0000-00000000c1a1', 'Claim test');
insert into public.studio_posts(workspace_id, id, line, caption, channels, scheduled_at, retry_after, sheet_dirty, status)
values
  ('00000000-0000-0000-0000-00000000c1a1','due','L','C','{IG}', now()-interval '1 hour', now()-interval '1 minute', true, 'Scheduled'),
  ('00000000-0000-0000-0000-00000000c1a1','later','L','C','{IG}', now()+interval '7 days', now()-interval '1 hour', true, 'Scheduled'),
  ('00000000-0000-0000-0000-00000000c1a1','waiting','L','C','{IG}', now()-interval '1 hour', now()+interval '1 minute', true, 'Scheduled'),
  ('00000000-0000-0000-0000-00000000c1a1','done','L','C','{IG}', now()-interval '1 hour', now()-interval '1 minute', false, 'Published');
do $$
declare got text;
begin
  select string_agg(id, ',' order by id) into got from public.studio_claim('00000000-0000-0000-0000-00000000c1a1','telegram');
  if got is distinct from 'due' then raise exception 'telegram claimed %, wanted due', got; end if;
  select string_agg(id, ',' order by id) into got from public.studio_claim('00000000-0000-0000-0000-00000000c1a1','telegram');
  if got is not null then raise exception 'reminder claimed twice: %', got; end if;
  select string_agg(id, ',' order by id) into got from public.studio_claim('00000000-0000-0000-0000-00000000c1a1','sheet');
  if got is distinct from 'later' then raise exception 'sheet claimed %, wanted later', got; end if;
  -- Telegram done, leases released: both dirty posts now go in one run.
  update public.studio_posts set lease_until=null, sending_since=null where workspace_id='00000000-0000-0000-0000-00000000c1a1';
  select string_agg(id, ',' order by id) into got from public.studio_claim('00000000-0000-0000-0000-00000000c1a1','sheet');
  if got is distinct from 'due,later' then raise exception 'sheet claimed %, wanted due,later', got; end if;
end $$;
rollback;
