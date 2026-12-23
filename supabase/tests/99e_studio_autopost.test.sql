-- Auto-posting: only opted-in posts are claimed, once; the reminder waits for every auto channel; edits retry only what failed.
begin;
insert into public.studio_workspaces(id, name) values ('00000000-0000-0000-0000-00000000e1e1', 'Auto test');
insert into public.studio_posts(workspace_id, id, line, caption, channels, scheduled_at, retry_after, sheet_dirty, status, auto_accounts)
select '00000000-0000-0000-0000-00000000e1e1', id, 'L', 'C', '{FB,IG}', now()+at, now()-interval '1 minute', false, status, auto::jsonb
from (values
  ('manual',  interval '-1 minute', 'Scheduled', '{}'),
  ('auto',    interval '-2 minutes', 'Scheduled', '{"FB":"1","IG":"2"}'),
  ('later',   interval '1 hour',    'Scheduled', '{"FB":"1"}'),
  ('stopped', interval '-1 minute', 'Cancelled', '{"FB":"1"}'),
  ('stuck',   interval '-3 hours',  'Scheduled', '{"FB":"1"}')) v(id, at, status, auto);
do $$
declare ws uuid := '00000000-0000-0000-0000-00000000e1e1'; got text[];
begin
  select array_agg(id order by id) into got from public.studio_publish_claim();
  assert got = '{auto,stuck}', 'claims only due opted-in posts: ' || got::text;
  assert (select count(*) from public.studio_publish_claim()) = 0, 'a leased post is not claimed twice';
  update public.studio_posts set lease_until=null where workspace_id=ws;

  select array_agg(id order by id) into got from public.studio_claim(ws,'telegram');
  assert got = '{manual,stuck}', 'reminder waits for auto, but not for ever: ' || got::text;

  insert into public.studio_publications(workspace_id, post_id, channel, account_id, revision, state)
    values (ws,'auto','FB','1',0,'published'), (ws,'auto','IG','2',0,'container');
  assert (select count(*) from public.studio_claim(ws,'telegram')) = 0, 'container is not a result';
  update public.studio_publications set state='failed' where channel='IG';
  assert (select count(*) from public.studio_publish_claim()) = 0, 'every channel has a result';
  assert (select array_agg(id) from public.studio_claim(ws,'telegram')) = '{auto}', 'now it reminds';

  update public.studio_posts set lease_until=null, sending_since=null, revision=1 where id='auto';
  assert (select array_agg(id) from public.studio_publish_claim()) = '{auto}', 'an edited post retries the failed channel';
  update public.studio_publications set state='unknown' where channel='IG';
  update public.studio_posts set lease_until=null where id='auto';
  assert (select count(*) from public.studio_publish_claim()) = 0, 'an unknown result is never retried';
  update public.studio_posts set lease_until=now()-interval '1 second' where id='auto';
  assert (select count(*) from public.studio_publish_claim()) = 1, 'a run that died is picked up to finish';

  assert not has_table_privilege('authenticated','public.studio_publications','select'), 'no direct reads';
  assert not has_function_privilege('authenticated','public.studio_publish_claim()','execute'), 'no direct claims';
  assert not has_function_privilege('anon','public.studio_publish_claim()','execute'), 'no direct claims';
end $$;
rollback;
