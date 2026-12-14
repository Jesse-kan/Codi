-- Realtime publication membership. Run from the repo root (\i is relative).
begin;

-- publication missing: migration is a no-op (does not create it, does not fail)
drop publication if exists supabase_realtime;
savepoint missing;
\i supabase/migrations/20261214000350_realtime.sql
do $$ begin
  assert not exists (select 1 from pg_publication where pubname = 'supabase_realtime'), 'not created when absent';
end $$;
rollback to savepoint missing;

create publication supabase_realtime;
\i supabase/migrations/20261214000350_realtime.sql
do $$ begin
  assert (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename in ('orders', 'payment_reports')) = 2, 'both tables published after one run';
end $$;
\i supabase/migrations/20261214000350_realtime.sql
do $$ begin
  assert (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename in ('orders', 'payment_reports')) = 2, 'still two members after second run';
end $$;

rollback;
