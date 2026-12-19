-- Revert UI and studio-api first. Never drop a populated schedule snapshot.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public'
             and table_name='studio_posts' and column_name='destinations') then
    lock table public.studio_posts in access exclusive mode;
    if exists (select 1 from public.studio_posts where destinations <> '[]'::jsonb) then
      raise exception 'Saved destinations exist. Retain the column with the old application.';
    end if;
    alter table public.studio_posts drop column destinations;
  end if;
end $$;
