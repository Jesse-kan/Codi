-- Lets an approved post be cancelled. studio_claim only reminds about 'Scheduled' posts, so a cancelled one is never sent.
-- Rollback: move cancelled posts to another status first, then re-add the check without 'Cancelled'.
alter table public.studio_posts drop constraint if exists studio_posts_status_check;
alter table public.studio_posts add constraint studio_posts_status_check
  check (status in ('Scheduled', 'Sent', 'Published', 'DeliveryUnknown', 'Cancelled'));
