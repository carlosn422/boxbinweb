const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {loadTS,fixture,A,B}=require('./helpers/runtime.cjs');
const core=()=>loadTS('supabase/functions/_shared/ebay-core.ts');
const readyEnv={EBAY_ENABLED:'true',EBAY_CLIENT_ID:'client',EBAY_CLIENT_SECRET:'server-secret',EBAY_REDIRECT_NAME:'boxbin-redirect',EBAY_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64')};

test('eBay is disabled by default; production requires explicit activation and deletion configuration',()=>{
 const c=core();assert.equal(c.ebayConfig(()=>undefined).ready,false);
 assert.equal(c.ebayConfig(k=>readyEnv[k]).environment,'sandbox');
 assert.equal(c.ebayConfig(k=>({...readyEnv,EBAY_ENVIRONMENT:'production'})[k]).ready,false);
 assert.equal(c.ebayConfig(k=>({...readyEnv,EBAY_ENVIRONMENT:'production',EBAY_PRODUCTION_ENABLED:'true',EBAY_DELETION_VERIFY_TOKEN:'verify'})[k]).ready,true);
 const url=new URL(c.authorizationUrl(c.ebayConfig(k=>readyEnv[k]),'state'));
 assert.equal(url.host,'auth.sandbox.ebay.com');assert.equal(url.searchParams.get('redirect_uri'),'boxbin-redirect');assert.ok(!url.toString().includes('server-secret'));
 assert.equal(new URL(c.returnUrl(c.ebayConfig(k=>readyEnv[k]),'https://evil.test','failed')).host,'my.boxbin.app');
 assert.equal(c.returnUrl(c.ebayConfig(k=>readyEnv[k]),'app','connected'),'boxbin://ebay?ebay=connected');
});
test('OAuth credentials are encrypted and cannot be moved to a different connection',async()=>{
 const c=core(),key=readyEnv.EBAY_TOKEN_ENCRYPTION_KEY;
 const cipher=await c.encryptTokens({refresh_token:'secret-refresh'},key,'account-A');
 assert.ok(!cipher.includes('secret-refresh'));
 assert.equal((await c.decryptTokens(cipher,key,'account-A')).refresh_token,'secret-refresh');
 await assert.rejects(()=>c.decryptTokens(cipher,key,'account-B'));
 await assert.rejects(()=>c.decryptTokens(cipher.slice(0,-5)+'AAAAA',key,'account-A'));
});
test('publication validation rejects missing policies, fractions, invalid prices and private protocols',()=>{
 const c=core(),draft={title:'Camera',description:'Used camera',quantity:'2',price:'12,50',categoryId:'123',condition:'USED_EXCELLENT',paymentPolicyId:'1',returnPolicyId:'2',fulfillmentPolicyId:'3',location:'warehouse',imageUrls:['https://images.example.com/camera.jpg'],aspects:{Brand:['Canon']}};
 assert.equal(c.validateDraft(draft).price,'12.50');
 for(const bad of [{quantity:1.5},{quantity:0},{price:-1},{price:'1e4'},{categoryId:'../x'},{condition:'unknown'},{imageUrls:['file:///private']},{paymentPolicyId:''},{title:'x'.repeat(81)}]) assert.throws(()=>c.validateDraft({...draft,...bad}));
});
test('orders import paid sales only; full cancellations restock while refunds alone do not',()=>{
 const c=core(),order={orderId:'o1',creationDate:'2026-12-01T00:00:00Z',orderPaymentStatus:'PAID',lineItems:[{sku:'boxbin-1',lineItemId:'l1',quantity:2,lineItemCost:{value:'25.00',currency:'USD'}}]};
 assert.equal(c.orderLines(order)[0].p_unit_price,12.5);assert.equal(c.orderLines(order)[0].p_total,25);
 assert.equal(c.orderLines({...order,orderPaymentStatus:'PENDING'}).length,0);
 assert.equal(c.orderLines({...order,orderPaymentStatus:'FULLY_REFUNDED'}).length,0);
 assert.equal(c.orderLines({...order,orderPaymentStatus:'FULLY_REFUNDED',cancelStatus:{cancelState:'CANCELED'}})[0].p_canceled,true);
 assert.throws(()=>c.orderLines({...order,lineItems:[{...order.lineItems[0],quantity:0}]}));
});
test('notification signatures verify signed JSON and reject altered data',()=>{
 const {verifyNotification}=loadTS('supabase/functions/_shared/ebay-notifications.ts',{'https://esm.sh/@supabase/supabase-js@2.109.0':{createClient(){throw Error('unused')}}});
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const raw=JSON.stringify({metadata:{topic:'MARKETPLACE_ACCOUNT_DELETION'},notification:{data:{userId:'ebay-A'}}});
 const pem=publicKey.export({type:'spki',format:'pem'});
 for(const digest of ['SHA256','SHA1']) {
  const signature=crypto.sign(digest,Buffer.from(raw),privateKey).toString('base64');
  assert.equal(verifyNotification(raw,signature,pem,digest),true);
  assert.equal(verifyNotification(raw.replace('ebay-A','ebay-B'),signature,pem,digest),false);
 }
});

test('SQL: production order sync is idempotent, blocks manual double sales and reverses once',async()=>{
 const db=await fixture();
 try {
  await db.exec(`alter table items add column "updatedAt" text;grant all on items to service_role;alter table items alter column value type jsonb using to_jsonb(value);
    grant select,update,insert,delete on items to authenticated;grant select on shared_access to authenticated;
    update items set quantity=5,cuantity='5',sale_status='for_sale',sale_price='10' where id='item-1';
    insert into ebay_connections(id,actor,owner_id,environment,ebay_user_id) values('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','${A}','${A}','production','seller-A');`);
  const connection='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  await db.exec('set role service_role');
  const draft={quantity:5,price:'10.00'};
  const l=(await db.query('select ebay_reserve_listing($1,$2,$3,$4) l',[connection,'item-1',5,draft])).rows[0].l;
  await db.query('select ebay_finish_listing($1,$2,$3)',[l.id,'100','200']);
  const apply=(cancel=false,qty=2,line='line-1')=>db.query('select ebay_apply_order_line($1,$2,$3,$4,$5,$6,$7,$8) r',[connection,l.sku,'order-1',line,qty,10,'2026-12-06T01:00:00Z',cancel]);
  assert.equal((await apply()).rows[0].r,'recorded');assert.equal((await apply()).rows[0].r,'duplicate');
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),3);
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,1);
  await assert.rejects(()=>apply(false,4,'line-2'),/EBAY_STOCK_CONFLICT/);
  await db.exec(`reset role;set role authenticated;set request.jwt.claim.sub='${A}'`);
  await assert.rejects(()=>db.query("update items set quantity=0 where id='item-1'"),/SALES_EBAY_MANAGED/);
  await assert.rejects(()=>db.query("delete from items where id='item-1'"),/SALES_EBAY_MANAGED/);
  await assert.rejects(()=>db.query("select inventory_record_sale('item-1',1,10,gen_random_uuid(),3)"),/SALES_EBAY_MANAGED/);
  const sale=(await db.query('select id from item_sales')).rows[0].id;
  await assert.rejects(()=>db.query('select inventory_reverse_sale($1)',[sale]),/SALES_EBAY_MANAGED/);
  await assert.rejects(()=>db.query('select * from ebay_connections'),/permission denied/);
  await assert.rejects(()=>db.query('select ebay_delete_account($1,$2)',['seller-A','production']),/permission denied/);
  await db.exec('reset role;set role service_role');
  assert.equal((await apply(true)).rows[0].r,'canceled');assert.equal((await apply(true)).rows[0].r,'duplicate');
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),5);
  await db.query('select ebay_delete_account($1,$2)',['seller-A','production']);
  assert.equal((await db.query('select count(*) n from ebay_connections')).rows[0].n,0);
  assert.equal((await db.query('select count(*) n from ebay_order_lines')).rows[0].n,0);
  assert.equal((await db.query('select listing_url from item_sales')).rows[0].listing_url,null);
  await db.query('select ebay_delete_account($1,$2)',['seller-A','production']);
 }finally{await db.close();}
});
test('SQL: sandbox orders never deduct or restore real stock; leases serialize workers',async()=>{
 const db=await fixture();
 try {
  await db.exec(`alter table items add column "updatedAt" text;grant all on items to service_role;update items set quantity=2 where id='item-1';
    insert into ebay_connections(id,actor,owner_id,environment,ebay_user_id) values('bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb','${B}','${B}','sandbox','seller-B'),('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','${A}','${A}','sandbox','seller-A');set role service_role;`);
  const c='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',lease='cccccccc-cccc-4ccc-cccc-cccccccccccc';
  assert.equal((await db.query('select ebay_take_lease($1,$2) ok',[c,lease])).rows[0].ok,true);
  assert.equal((await db.query('select ebay_take_lease($1,gen_random_uuid()) ok',[c])).rows[0].ok,false);
  await assert.rejects(()=>db.query('select ebay_reserve_listing($1,$2,$3,$4)',['bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb','item-1',1,{}]),/EBAY_ITEM_UNAVAILABLE/);
  const l=(await db.query('select ebay_reserve_listing($1,$2,$3,$4) l',[c,'item-1',2,{price:'5'}])).rows[0].l;
  await db.query('select ebay_finish_listing($1,$2,$3)',[l.id,'100','200']);
  for(const cancel of [false,true]) await db.query('select ebay_apply_order_line($1,$2,$3,$4,$5,$6,$7,$8)',[c,l.sku,'o1','l1',1,5,null,cancel]);
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),2);
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,0);
  await db.query('select ebay_release_lease($1,$2)',[c,lease]);
  assert.equal((await db.query('select ebay_take_lease($1,$2) ok',[c,lease])).rows[0].ok,true);
 }finally{await db.close();}
});

test('HTTP + SQL: authorization, one-use OAuth callback, ambiguous publication recovery, and order sync',async()=>{
 const db=await fixture();
 try {
  await db.exec(`alter table items add column "updatedAt" text;update items set quantity=5,cuantity='5',sale_status='for_sale',sale_price='10' where id='item-1'`);
  const env={...readyEnv,EBAY_ENVIRONMENT:'production',EBAY_PRODUCTION_ENABLED:'true',EBAY_DELETION_VERIFY_TOKEN:'verify',SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'private',EBAY_SYNC_SECRET:'job-secret'};
  const adapter=require('./helpers/ebay-db.cjs').adapter(db);
  let remoteOffer=null,inventory=null,createAttempts=0,publishAttempts=0,paid=false;
  const fetch=async(url,opts={})=>{
   const u=new URL(url),method=opts.method||'GET',body=opts.body&&String(opts.body).startsWith('{')?JSON.parse(opts.body):null;
   if(u.pathname==='/identity/v1/oauth2/token')return Response.json({access_token:'access',refresh_token:'refresh',expires_in:7200});
   if(u.pathname==='/commerce/identity/v1/user/'){assert.equal(u.hostname,'apiz.ebay.com');return Response.json({userId:'seller-A',username:'seller'})}
   if(u.pathname.endsWith('/get_default_category_tree_id'))return Response.json({categoryTreeId:'0'});
   if(u.pathname.endsWith('/get_item_aspects_for_category'))return Response.json({aspects:[]});
   if(u.pathname.endsWith('/get_item_condition_policies'))return Response.json({itemConditionPolicies:[{itemConditions:[{conditionId:'3000',conditionDescription:'Used'}]}]});
   if(u.pathname==='/sell/inventory/v1/offer'&&method==='GET')return remoteOffer?Response.json({offers:[remoteOffer]}):Response.json({errors:[{message:'Not found'}]},{status:404});
   if(u.pathname.includes('/inventory_item/')&&method==='PUT'){inventory=body;return new Response(null,{status:204})}
   if(u.pathname==='/sell/inventory/v1/offer'&&method==='POST'){
    createAttempts++;remoteOffer={offerId:'100',sku:body.sku,marketplaceId:'EBAY_US',format:'FIXED_PRICE',status:'UNPUBLISHED'};
    return Response.json({errors:[{message:'Temporarily unavailable'}]},{status:503}); // eBay committed; response lost
   }
   if(u.pathname==='/sell/inventory/v1/offer/100'&&method==='PUT')return new Response(null,{status:204});
   if(u.pathname.endsWith('/100/publish')){publishAttempts++;remoteOffer.status='PUBLISHED';remoteOffer.listing={listingId:'200'};return Response.json({listingId:'200'})}
   if(u.pathname==='/sell/fulfillment/v1/order')return Response.json({orders:paid?[{orderId:'o1',creationDate:new Date().toISOString(),orderPaymentStatus:'PAID',lineItems:[{sku:remoteOffer.sku,lineItemId:'l1',quantity:2,lineItemCost:{value:'20',currency:'USD'}}]}]:[]});
   throw Error('Unmocked endpoint '+method+' '+u.pathname);
  };
  const server=loadTS('supabase/functions/_shared/ebay-server.ts',{'https://esm.sh/@supabase/supabase-js@2.109.0':{createClient:()=>adapter}},{fetch,Deno:{env:{get:k=>env[k]}}});
  const request=(body,token='test-session')=>server.ebayHandler(new Request('https://project.supabase.co/functions/v1/boxbin-ebay',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({owner:A,...body})}));
  assert.equal((await request({action:'status'},'invalid')).status,401);
  assert.equal((await request({action:'status',owner:B})).status,403);
  let status=await (await request({action:'status'})).json();assert.equal(status.connected,false);
  const consent=await (await request({action:'connect',destination:'app'})).json();
  const state=new URL(consent.url).searchParams.get('state');
  assert.ok(!(await db.query('select state_hash from ebay_oauth_states')).rows[0].state_hash.includes(state));
  const callback=new Request('https://project.supabase.co/functions/v1/boxbin-ebay-callback?'+new URLSearchParams({state,code:'authorization-code'}));
  assert.equal((await server.ebayCallback(callback)).headers.get('Location'),'boxbin://ebay?ebay=connected');
  assert.equal((await server.ebayCallback(callback)).headers.get('Location'),'https://my.boxbin.app/sales/ebay?ebay=failed');
  status=await (await request({action:'status'})).json();assert.equal(status.connected,true);assert.ok(!JSON.stringify(status).includes('refresh'));
  const draft={title:'Camera',description:'Used camera',quantity:'5',price:'10',categoryId:'123',condition:'USED_EXCELLENT',paymentPolicyId:'1',returnPolicyId:'2',fulfillmentPolicyId:'3',location:'warehouse',imageUrls:['https://images.example.com/camera.jpg'],aspects:{}};
  assert.equal((await request({action:'publish',itemId:'item-1',draft})).status,400);
  const failed=await request({action:'publish',itemId:'item-1',draft,confirm:true});assert.equal(failed.status,502);
  assert.equal((await db.query('select state from ebay_listings')).rows[0].state,'publishing');
  const retried=await request({action:'publish',itemId:'item-1',draft,confirm:true});assert.equal(retried.status,200,JSON.stringify(await retried.clone().json()));
  assert.equal(createAttempts,1);assert.equal(publishAttempts,1);assert.equal(inventory.availability.shipToLocationAvailability.quantity,5);
  await request({action:'publish',itemId:'item-1',draft,confirm:true});assert.equal(publishAttempts,1);
  assert.equal((await request({action:'disconnect'})).status,409);
  paid=true;
  for(let n=0;n<2;n++){const r=await request({action:'sync'});assert.equal(r.status,200,JSON.stringify(await r.clone().json()))}
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),3);
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,1);
  const noJob=await server.ebaySyncJob(new Request('https://project.supabase.co/functions/v1/boxbin-ebay-sync',{method:'POST'}));assert.equal(noJob.status,401);
 }finally{await db.close();}
});
