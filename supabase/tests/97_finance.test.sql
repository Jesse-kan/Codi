begin;
insert into public.studio_workspaces(id,name) values
 ('11111111-0000-0000-0000-000000000011','A'),('22222222-0000-0000-0000-000000000022','B');
insert into auth.users(id,email) values
 ('aaaaaaaa-0000-0000-0000-000000000011','test-a@example.test'),
 ('bbbbbbbb-0000-0000-0000-000000000022','test-b@example.test');
insert into public.studio_members(workspace_id,user_id,role) values
 ('11111111-0000-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-000000000011','owner'),
 ('11111111-0000-0000-0000-000000000011','bbbbbbbb-0000-0000-0000-000000000022','editor'),
 ('22222222-0000-0000-0000-000000000022','bbbbbbbb-0000-0000-0000-000000000022','owner');
insert into public.orders(id,workspace_id,order_code,sale_price,profit,customer_token,status) values
 ('aaaaaaaa-1234-0000-0000-000000000000','11111111-0000-0000-0000-000000000011','CD1',100000,20000,'finance-test','completed'),
 ('aaaaaaaa-1234-0000-0000-000000000001','11111111-0000-0000-0000-000000000011','CD2',90000,10000,'finance-test2','deposited');
insert into public.order_payments(order_id,kind,amount,confirmed_at) values
 ('aaaaaaaa-1234-0000-0000-000000000000','deposit',50000,'2025-01-01 16:59:59+00'),
 ('aaaaaaaa-1234-0000-0000-000000000000','settlement',50000,'2025-01-01 17:00+00'),
 ('aaaaaaaa-1234-0000-0000-000000000001','deposit',30000,'2025-01-01 17:00+00');
insert into public.order_activity(workspace_id,order_id,action,at) values
 ('11111111-0000-0000-0000-000000000011','aaaaaaaa-1234-0000-0000-000000000000','completed','2025-01-02 17:00+00');
insert into public.fx_overrides(workspace_id,code,vnd_per_unit) values ('11111111-0000-0000-0000-000000000011','CNY',3950);
set local role authenticated;
set local request.jwt.claim.sub='aaaaaaaa-0000-0000-0000-000000000011';
do $$
declare a uuid:='11111111-0000-0000-0000-000000000011';
 b uuid:='22222222-0000-0000-0000-000000000022';
 k uuid:=gen_random_uuid(); d date:='2025-01-02'; r jsonb;
begin
 assert not has_table_privilege('authenticated','public.finance_entries','INSERT,UPDATE,DELETE');
 assert not has_function_privilege('anon','public.finance_report(uuid,date,date)','execute');
 assert not has_function_privilege('anon','public.save_finance_entry(uuid,uuid,int,date,int,bigint,bigint,text,boolean)','execute');
 assert public.studio_pricing(b) is null;
 assert public.studio_pricing(a)->>'rate'='3950';
 assert public.save_finance_entry(a,k,0,d,4,500,0,'ad',false)=1;
 begin
  perform public.save_finance_entry(a,k,0,d,4,500,0,'replay',false);
  raise exception 'duplicate accepted';
 exception when raise_exception then assert sqlerrm='ENTRY_CONFLICT'; end;
 begin
  perform public.save_finance_entry(a,k,1,d,3,500,400,'bad',false);
  raise exception 'cost accepted';
 exception when check_violation then null; end;
 assert public.save_finance_entry(a,k,1,d,0,500,100,'sale',false)=2;
 r:=public.finance_report(a,d,d);
 assert jsonb_array_length(r->'sales')=0;
 assert jsonb_array_length(r->'payments')=2;
 assert r#>>'{journal,0,cost}'='100';
 r:=public.finance_report(a,d+1,d+1);
 assert r#>>'{sales,0,cost}'='80000';
 assert jsonb_array_length(r->'payments')=0;
 perform set_config('request.jwt.claim.sub','bbbbbbbb-0000-0000-0000-000000000022',true);
 assert (select count(*) from public.finance_entries)=0;
 assert public.finance_report(b,d,d)->'journal'='[]'::jsonb;
 begin
  perform public.finance_report(a,d,d);
  raise exception 'read accepted';
 exception when raise_exception then assert sqlerrm='FORBIDDEN'; end;
 begin
  perform public.save_finance_entry(a,k,2,d,4,500,0,'foreign',true);
  raise exception 'write accepted';
 exception when raise_exception then assert sqlerrm='FORBIDDEN'; end;
 begin
  perform public.save_finance_entry(b,k,2,d,4,500,0,'foreign',true);
  raise exception 'wrong workspace accepted';
 exception when raise_exception then assert sqlerrm='ENTRY_CONFLICT'; end;
 perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000011',true);
 begin
  perform public.save_finance_entry(a,k,1,d,4,500,0,'stale',true);
  raise exception 'stale delete accepted';
 exception when raise_exception then assert sqlerrm='ENTRY_CONFLICT'; end;
 assert public.save_finance_entry(a,k,2,d,0,500,100,'sale',true)=3;
 assert public.finance_report(a,d,d)->'journal'='[]'::jsonb;
end $$;
rollback;
