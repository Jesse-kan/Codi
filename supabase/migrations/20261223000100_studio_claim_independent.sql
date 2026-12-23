-- Sheets trouble must not silence the posting reminder, and one failing post must not block the ones behind it.
-- Changes to studio_claim, everything else is the body from schema/existing.sql:
--   1. telegram no longer waits for sheet_dirty = false;
--   2. sheet takes up to 5 posts per run (was 1), longest-waiting first, so a failing post goes to the back.
-- Rollback: run the studio_claim definition in supabase/schema/existing.sql.
CREATE OR REPLACE FUNCTION public.studio_claim(shop uuid, job text)
 RETURNS SETOF studio_posts
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if job not in ('sheet', 'telegram') then raise exception 'Invalid job'; end if;
  perform 1 from public.studio_workspaces where id=shop for update;

  update public.studio_posts set status='DeliveryUnknown', sending_since=null, lease_until=null,
    sheet_dirty=true, retry_after=now(), last_error='Không xác nhận được Telegram đã nhận tin'
  where workspace_id=shop and status='Scheduled' and sending_since < now() - interval '5 minutes';

  return query with candidates as (
    select p.workspace_id, p.id from public.studio_posts p
    where p.workspace_id=shop and (p.lease_until is null or p.lease_until < now()) and p.retry_after <= now()
      and p.sending_since is null
      and ((job='sheet' and p.sheet_dirty and not exists (
          select 1 from public.studio_posts pending where pending.workspace_id=shop
            and pending.sheet_dirty and pending.sending_since is null and pending.lease_until >= now()
        ))
        or (job='telegram' and p.status='Scheduled' and p.scheduled_at <= now()))
    order by case when job='sheet' then p.retry_after else p.scheduled_at end, p.scheduled_at limit 5 for update skip locked
  )
  update public.studio_posts p set lease_until=now()+interval '5 minutes',
    sending_since=case when job='telegram' then now() else null end
  from candidates c where p.workspace_id=c.workspace_id and p.id=c.id returning p.*;
end;
$function$;
