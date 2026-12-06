const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,loadTS,A,B}=require('./helpers/runtime.cjs');

test('sale prices, quantities and store labels agree across app and web',()=>{
 const web=loadTS('src/lib/itemSales.ts');
 const app=loadTS('../Binventory/src/lib/itemSales.ts');
 for(const sales of [web,app]) {
  assert.equal(sales.readSalePrice('12,50'),12.5);
  assert.equal(sales.readSalePrice('1,234.56'),1234.56);
  assert.equal(sales.readSalePrice('1.234,56'),1234.56);
  for(const bad of ['-5','abc','12.3456','Infinity','1,2,3']) assert.equal(sales.readSalePrice(bad),null);
  assert.equal(sales.saleQuantity({quantity:0,cuantity:3}),0);
  assert.equal(sales.saleQuantity({quantity:-1}),0);
  assert.equal(sales.saleQuantity({cuantity:'2.5'}),2.5);
  assert.notEqual(sales.getSaleStoreLabel('https://ebay.example.org'),'eBay');
  assert.equal(sales.getSaleStoreLabel('https://www.ebay.com/itm/123'),'eBay');
  assert.equal(sales.normalizeSaleUrl('javascript:alert(1)'),'');
  assert.equal(sales.normalizeSaleUrl('https://user:pass@example.com'),'');
  assert.throws(()=>sales.buildSalePayload({enabled:true,salePrice:'-2'}),/SALES_INVALID_PRICE/);
  assert.equal(sales.buildSalePayload({enabled:true,salePrice:'12,50'}).sale_price,'12.50');
  const totals=sales.salesTotals([{sale_status:'for_sale',quantity:8,sale_price:'12.50'}],[{quantity:2,unit_price:10,reversed_at:null},{quantity:3,unit_price:9,reversed_at:'now'}]);
  assert.equal(totals.forSaleTotal,100);assert.equal(totals.soldCount,2);assert.equal(totals.soldTotal,20);
 }
});

test('sales transaction handles partial stock, replay, reversal, permissions and durable history',async()=>{
 const db=await fixture();
 await db.exec('alter table items add column if not exists "updatedAt" text; grant select,insert,update,delete on items to authenticated; grant select on shared_access to authenticated; alter table items alter column value type jsonb using to_jsonb(value); alter table items enable row level security;');
 try {
  await db.exec(`update items set quantity=10,cuantity='10',value='50',sale_status='for_sale',sale_price='12.50' where id='item-1'; set role authenticated; set request.jwt.claim.sub='${A}'`);
  const record=(id,qty,price,expected,item='item-1')=>db.query('select inventory_record_sale($1,$2,$3,$4,$5) r',[item,qty,price,id,expected]);
  const first='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',second='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  const saved=(await record(first,2,12.5,10)).rows[0].r;
  assert.equal(Number(saved.quantity),8);assert.equal(Number(saved.cuantity),8);assert.equal(Number(saved.value),50);assert.equal(saved.sale_status,'for_sale');
  await record(first,2,12.5,10);
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),8);
  await assert.rejects(()=>record(first,3,12.5,8),/SALES_REQUEST_MISMATCH/);
  await assert.rejects(()=>record(second,2,12.5,10),/SALES_STOCK_CHANGED/);
  await assert.rejects(()=>record(second,9,12.5,8),/SALES_INVALID_QUANTITY/);
  await assert.rejects(()=>record(second,1,-1,8),/SALES_INVALID_PRICE/);
  const sold=(await record(second,8,12.5,8)).rows[0].r;assert.equal(Number(sold.quantity),0);assert.equal(sold.sale_status,'sold');
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,2);
  await db.query('select inventory_reverse_sale($1)',[first]);
  await db.query('select inventory_reverse_sale($1)',[first]);
  assert.equal(Number((await db.query("select quantity from items where id='item-1'")).rows[0].quantity),2);
  await db.exec("update items set sale_status='not_for_sale',sale_price=null,sale_url=null,sold_at=null where id='item-1'");
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,2);
  await db.exec(`set request.jwt.claim.sub='${B}'`);
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,0);
  await assert.rejects(()=>record('cccccccc-cccc-4ccc-cccc-cccccccccccc',1,12.5,2),/SALES_FORBIDDEN/);
  await assert.rejects(()=>db.query('select inventory_reverse_sale($1)',[second]),/SALES_FORBIDDEN/);
  await assert.rejects(()=>db.query("insert into item_sales(item_id,owner_id,item_name,quantity,unit_price) values('x',$1,'x',1,1)",[B]),/permission denied/);
  await db.exec(`set request.jwt.claim.sub='${A}'; delete from items where id='item-1'`);
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,2);
  await assert.rejects(()=>db.query('select inventory_reverse_sale($1)',[second]),/SALES_ITEM_REMOVED/);
 }finally{await db.close();}
});

test('legacy clients marking sold also record exactly once and preserve inventory valuation',async()=>{
 const db=await fixture();
 await db.exec('alter table items add column if not exists "updatedAt" text; grant select,insert,update,delete on items to authenticated; grant select on shared_access to authenticated; alter table items alter column value type jsonb using to_jsonb(value); alter table items enable row level security;');
 try {
  await db.exec(`set role authenticated;set request.jwt.claim.sub='${A}';update items set sale_price='7.25',sale_status='sold' where id='item-2'`);
  let item=(await db.query("select * from items where id='item-2'")).rows[0];
  assert.equal(Number(item.quantity),0);assert.equal(Number(item.value),100);
  assert.equal(Number((await db.query("select quantity from item_sales where item_id='item-2'")).rows[0].quantity),2);
  await db.exec("update items set sale_status='sold',name='Edited after sale' where id='item-2'");
  assert.equal((await db.query('select count(*) n from item_sales')).rows[0].n,1);
  assert.equal((await db.query('select item_name from item_sales')).rows[0].item_name,'Taladro 2');
  await assert.rejects(()=>db.exec("update items set sale_price='-3' where id='item-3'"),/SALES_INVALID_PRICE/);
 }finally{await db.close();}
});

test('legacy history import and reversal preserve quantities that were never deducted',async()=>{
 const db=await fixture();
 try {
  await db.exec(`alter table items add column "updatedAt" text; grant select,update on items to authenticated; grant select on shared_access to authenticated;
    alter table items disable trigger inventory_sale_transition;
    update items set sale_status='sold',sale_price='8.50',sold_at='2026-11-20T00:00:00Z' where id='item-1';`);
  const migration=require('node:fs').readFileSync('supabase/migrations/202612050002_item_sales_history.sql','utf8');
  await db.exec(migration.match(/insert into public.item_sales\(item_id[\s\S]+?from public.items where[\s\S]+?;/)[0]);
  await db.exec(`alter table items enable trigger inventory_sale_transition;set role authenticated;set request.jwt.claim.sub='${A}'`);
  const receipt=(await db.query('select * from item_sales')).rows[0];
  assert.equal(receipt.stock_applied,false);assert.equal(Number(receipt.quantity),2);
  const item=(await db.query('select inventory_reverse_sale($1) r',[receipt.id])).rows[0].r;
  assert.equal(Number(item.cuantity),2);assert.equal(Number(item.quantity),2);assert.equal(item.sale_status,'for_sale');
 }finally{await db.close();}
});
