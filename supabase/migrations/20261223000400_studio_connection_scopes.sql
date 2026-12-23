-- What Meta says each connection is allowed to do (debug_token). Null: not asked yet. No credentials.
-- Rollback: alter table public.studio_connections drop column scopes;
alter table public.studio_connections add column if not exists scopes text[];
