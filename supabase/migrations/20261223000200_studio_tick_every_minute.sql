-- studio-api now writes to Sheets right after a save. The tick is the safety net (retries, busy posts) and sends the
-- Telegram reminders, so it runs every minute instead of every 15. Same command, only the schedule changes.
-- An every-minute job adds 1440 log rows a day, so its own log is trimmed to 7 days.
-- Rollback: select cron.unschedule('studio-tick-log');
--   select cron.unschedule('studio-tick'); select cron.schedule('studio-tick', '*/15 * * * *', 'select public.run_studio_tick()');
do $$
begin
  if exists (select 1 from cron.job where jobname = 'studio-tick') then
    perform cron.unschedule('studio-tick');
  end if;
  perform cron.schedule('studio-tick', '* * * * *', 'select public.run_studio_tick()');
  if exists (select 1 from cron.job where jobname = 'studio-tick-log') then
    perform cron.unschedule('studio-tick-log');
  end if;
  perform cron.schedule('studio-tick-log', '40 19 * * *',
    $c$delete from cron.job_run_details where end_time < now() - interval '7 days'
      and command = 'select public.run_studio_tick()'$c$);
end $$;
