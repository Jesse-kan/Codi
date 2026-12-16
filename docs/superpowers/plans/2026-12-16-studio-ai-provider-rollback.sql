-- Rollback for supabase/migrations/20261216000200_studio_ai_provider.sql.
-- Run by hand in the Supabase SQL Editor ONLY if you want to undo the feature.
-- It removes the set_studio_ai_provider RPC and the ai_provider column (the chosen default is lost;
-- the next migration run starts again from 'gemini').
-- After rolling back, also redeploy the previous studio-api (which only knows Claude) and the previous Studio page.
-- The studio-api in this PR keeps working without the column (it falls back to 'gemini'), so redeploy order is not critical.

begin;
drop function if exists public.set_studio_ai_provider(uuid, text);
alter table public.studio_workspaces drop column if exists ai_provider;
commit;
