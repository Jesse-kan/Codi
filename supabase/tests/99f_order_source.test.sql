-- Orders linked to posts and products: owner only, same shop only, allowed after completion, survives an edit.
begin;
insert into public.studio_workspaces(id,name,state) values
 ('11111111-0000-0000-0000-0000000000f1','A','{"products":[{"id":"p_1","name":"Áo len","line":"Cafe"}]}'),
 ('22222222-0000-0000-0000-0000000000f2','B','{"products":null}');
insert into auth.users(id,email) values
 ('aaaaaaaa-0000-0000-0000-0000000000f1','src-a@example.test'),('bbbbbbbb-0000-0000-0000-0000000000f2','src-b@example.test');
insert into public.studio_members(workspace_id,user_id,role) values
 ('11111111-0000-0000-0000-0000000000f1','aaaaaaaa-0000-0000-0000-0000000000f1','owner'),
 ('11111111-0000-0000-0000-0000000000f1','bbbbbbbb-0000-0000-0000-0000000000f2','editor'),
 ('22222222-0000-0000-0000-0000000000f2','bbbbbbbb-0000-0000-0000-0000000000f2','owner');
insert into public.studio_posts(workspace_id,id,line,caption,channels,scheduled_at,sheet_dirty,status,product_ids) values
 ('11111111-0000-0000-0000-0000000000f1','d_1','Cafe','Bài một','{FB}',now()-interval '1 day',false,'Sent','{p_1}'),
 ('11111111-0000-0000-0000-0000000000f1','d_next','Cafe','Chưa đăng','{FB}',now()+interval '1 day',false,'Scheduled','{}'),
 ('11111111-0000-0000-0000-0000000000f1','d_off','Cafe','Đã hủy','{FB}',now()-interval '1 day',false,'Cancelled','{}'),
 ('22222222-0000-0000-0000-0000000000f2','d_b','X','Bài shop B','{FB}',now()-interval '1 day',false,'Sent','{}');
set local role authenticated;
set local request.jwt.claim.sub='aaaaaaaa-0000-0000-0000-0000000000f1';
do $$
declare a uuid:='11111111-0000-0000-0000-0000000000f1'; r jsonb; o jsonb; d date:=(now() at time zone 'Asia/Ho_Chi_Minh')::date; bad jsonb;
 item jsonb:='{"name":"Áo","qty":2,"unit_price":100,"ship_fee":0,"fee_type":"vnd","fee_val":10,"subtotal_vnd":220}';
begin
 assert not has_function_privilege('anon','public.post_results(uuid,date,date)','execute');
 assert not has_function_privilege('anon','public.set_order_source(uuid,int,jsonb)','execute');
 assert not has_function_privilege('anon','public.order_source_options(uuid,text)','execute');
 assert not has_function_privilege('authenticated','public._apply_order_source(uuid,jsonb)','execute');
 assert not has_function_privilege('authenticated','public._studio_products(uuid)','execute');

 r:=public.order_source_options(a);
 assert jsonb_array_length(r->'posts')=1 and r->'posts'->0->>'id'='d_1', 'only posts already out: '||r::text;
 assert r->'products'->0->>'line'='Cafe';
 assert jsonb_array_length(public.order_source_options(a,'d_off')->'posts')=2, 'keeps the current link';

 o:=public.save_order(a, jsonb_build_object('order_code','S1','currency','VND','exchange_rate',1,'sale_price',440,'profit',40,
   'items',jsonb_build_array(item,item),'source','{"kind":"post","post_id":"d_1","channel":"FB","products":["p_1",null]}'::jsonb), null);
 assert (select source_post_id from public.orders where order_code='S1' and workspace_id=a)='d_1';
 assert (select array_agg(product_id order by position) from public.order_items where order_id=(o->>'id')::uuid)=array['p_1',null];

 foreach bad in array array['{"kind":"post","post_id":"d_b"}','{"kind":"post"}','{"kind":"other","post_id":"d_1"}','{"kind":"x"}',
   '{"kind":"post","post_id":"d_1","channel":"TikTok"}','{"kind":null,"products":["a b"]}','{"kind":null,"products":"p_1"}','[]','null']::jsonb[] loop
  begin perform public.set_order_source((o->>'id')::uuid,1,bad); assert false,'accepted '||bad::text;
  exception when raise_exception then assert sqlerrm='INVALID_SOURCE', bad::text||' '||sqlerrm; end;
 end loop;
 begin perform public.set_order_source((o->>'id')::uuid,9,'{"kind":"other"}'); assert false; exception when raise_exception then assert sqlerrm='VERSION_CONFLICT'; end;

 -- an edit without "source" keeps the order link
 perform public.save_order(a, jsonb_build_object('id',o->>'id','notes','x'), 1);
 r:=public.post_results(a,d,d);
 assert r->'orders'->0->>'post_id'='d_1' and r->'orders'->0->'items'->0->>'product_id'='p_1', r::text;
 assert r->'posts'->0->>'id'='d_1' and jsonb_array_length(r->'posts')=1, 'credited post is listed even if older than the period: '||r::text;
 begin perform public.post_results(a,d-366,d); assert false; exception when raise_exception then assert sqlerrm='INVALID_PERIOD'; end;
 begin perform public.post_results(a,null,d); assert false; exception when raise_exception then assert sqlerrm='INVALID_PERIOD'; end;
end $$;
reset role;
update public.orders set status='completed' where order_code='S1' and workspace_id='11111111-0000-0000-0000-0000000000f1';
set local role authenticated;
do $$
declare o public.orders; r jsonb;
begin
 select * into o from public.orders where order_code='S1';
 r:=public.set_order_source(o.id,o.version,'{"kind":"other","products":[null,"p_1"]}');
 assert (select source_kind='other' and source_post_id is null and version=o.version+1 and sale_price=440 and status='completed' from public.orders where id=o.id), 'completed orders can be linked, nothing else changes';
 assert (select product_id from public.order_items where order_id=o.id and position=1)='p_1';
end $$;
set local request.jwt.claim.sub='bbbbbbbb-0000-0000-0000-0000000000f2';
do $$
declare a uuid:='11111111-0000-0000-0000-0000000000f1'; q text;
begin
 foreach q in array array['select public.post_results($1,current_date,current_date)','select public.order_source_options($1)'] loop
  begin execute q using a; assert false,'staff allowed: '||q; exception when raise_exception then assert sqlerrm='FORBIDDEN',sqlerrm; end;
 end loop;
 begin perform public.set_order_source(gen_random_uuid(),1,'{}'); assert false; exception when raise_exception then assert sqlerrm='FORBIDDEN'; end;
 assert public.order_source_options('22222222-0000-0000-0000-0000000000f2')->'products'='[]'::jsonb;
end $$;
rollback;
