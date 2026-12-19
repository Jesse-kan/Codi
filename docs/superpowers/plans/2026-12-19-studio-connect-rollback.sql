-- Disable studio-connect first. Keep any saved connections intact.
begin;
do $$begin
if to_regclass('public.studio_connections') is not null then
  if exists(select from public.studio_connections) then
    raise exception 'Disconnect accounts explicitly before removing this feature';
  end if;
end if;
end$$;
drop table if exists public.studio_oauth_pending, public.studio_connections;
commit;
