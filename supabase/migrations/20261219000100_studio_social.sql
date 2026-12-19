-- A snapshot of the public links selected at approval. No credentials.
alter table public.studio_posts
  add column destinations jsonb not null default '[]'::jsonb
  check (jsonb_typeof(destinations) = 'array');
