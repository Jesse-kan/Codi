-- Harness self-test: auth.uid() stub behaves like Supabase's.
do $$
begin
  assert auth.uid() is null, 'auth.uid() must be null with no claim';
end $$;

begin;
set local request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
begin
  assert auth.uid() = '11111111-1111-1111-1111-111111111111'::uuid,
    'auth.uid() must equal the claim sub';
end $$;
-- impersonation works for the standard roles
set local role authenticated;
do $$
begin
  assert current_user = 'authenticated', 'role switch to authenticated failed';
  assert auth.uid() = '11111111-1111-1111-1111-111111111111'::uuid, 'uid lost after role switch';
end $$;
rollback;

-- existing.sql loaded: the reference schema is present
do $$
begin
  assert to_regclass('public.studio_workspaces') is not null, 'existing.sql not loaded';
  assert to_regprocedure('public.studio_save_workspace(uuid,integer,jsonb)') is not null, 'studio_save_workspace missing';
end $$;
