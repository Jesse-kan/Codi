-- Rollback for supabase/migrations/20261218000100_studio_multi_shop.sql.
-- Run by hand in the Supabase SQL Editor ONLY if you want to undo the feature.
-- It removes the two functions the shop picker uses: create_my_shop(text) and my_studio_workspaces().
-- The migration added no table or column, so there is nothing else to drop.
-- Shops that were already created with create_my_shop are KEPT (their studio_workspaces, studio_members and
-- shop_settings rows stay as they are). A shop is removed only by a separate manual command, decided shop by shop.
-- After rolling back, also redeploy the previous Studio page (it calls these two functions).

begin;
drop function if exists public.create_my_shop(text);
drop function if exists public.my_studio_workspaces();
commit;
