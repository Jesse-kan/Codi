-- Publish orders and payment_reports to Supabase Realtime so the owner app's postgres_changes
-- subscriptions fire. Realtime applies RLS to these changes once the tables are published.
-- Idempotent; a no-op where the publication does not exist (local test harness).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['orders', 'payment_reports'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
