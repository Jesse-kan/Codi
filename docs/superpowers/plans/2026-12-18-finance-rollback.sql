-- Revert UI first. Preserve all manual transactions and their RLS. Re-enable with the function section only.
begin;
drop function if exists public.finance_report(uuid,date,date);
drop function if exists public.save_finance_entry(uuid,uuid,int,date,int,bigint,bigint,text,boolean);
drop function if exists public.studio_pricing(uuid);
commit;
