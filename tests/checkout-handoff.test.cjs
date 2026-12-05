const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, loadTS, A, B } = require('./helpers/runtime.cjs');
const checkout = { kind: 'tokens', account: A, priceId: 'price_A' };

test('handoff SQL: single use, expiration, account/product binding, limits and private access', async () => {
 const db = await fixture();
 const issue = (hash, data=checkout) => db.query('select issue_checkout_handoff($1,$2,$3)', [A, hash, data]);
 const consume = (hash, data=checkout) => db.query('select consume_checkout_handoff($1,$2) r', [hash, data]);
 try {
  const code = 'a'.repeat(64); await issue(code);
  assert.equal((await consume(code, {...checkout, account:B})).rows[0].r, null);
  assert.equal((await consume(code, {...checkout, priceId:'price_B'})).rows[0].r, null);
  const results = await Promise.all([consume(code),consume(code)]);
  assert.equal(results.filter(r=>r.rows[0].r?.actor===A).length,1);
  const expired='b'.repeat(64);await issue(expired);
  await db.query("update checkout_handoffs set expires_at=clock_timestamp()-interval '1 second' where code_hash=$1",[expired]);
  assert.equal((await consume(expired)).rows[0].r,null);
  for(const x of ['c','d','e','f']) await issue(x.repeat(64));
  await assert.rejects(()=>issue('0'.repeat(64)),/HANDOFF_RATE_LIMIT/);
  await db.exec('set role authenticated');
  await assert.rejects(()=>consume(code),/permission denied/);
  await assert.rejects(()=>issue('1'.repeat(64)),/permission denied/);
  await assert.rejects(()=>db.query('select * from checkout_handoffs'),/permission denied/);
  await db.exec('reset role;set role anon');
  await assert.rejects(()=>consume(code),/permission denied/);
 } finally { await db.close(); }
});

function server() {
 const state={user:{id:A,email:'test@example.test',email_confirmed_at:'2026-01-01'},consumed:false,stored:null,generated:0};
 const db={
  rpc:async(name,args)=>{
   if(name==='issue_checkout_handoff'){state.stored=args;return {data:null};}
   if(state.consumed || !state.stored || args.p_hash!==state.stored.p_hash || JSON.stringify(args.p_checkout)!==JSON.stringify(checkout))return {data:null};
   state.consumed=true;return {data:{actor:A,checkout}};
  },
  auth:{getUser:async token=>token==='app-token'?{data:{user:state.user}}:{error:{message:'invalid'},data:{}},admin:{
   getUserById:async()=>({data:{user:state.user}}),
   generateLink:async()=>{state.generated++;return {data:{user:{id:A},properties:{hashed_token:'SERVER_ONLY_OTP'}}};}
  },verifyOtp:async()=>({data:{session:{user:{id:A},access_token:'BROWSER_ACCESS',refresh_token:'BROWSER_REFRESH'}}})}
 };
 const api=loadTS('supabase/functions/_shared/checkout-handoff-server.ts',{'https://esm.sh/@supabase/supabase-js@2.109.0':{createClient:()=>db}},{Deno:{env:{get:()=> 'test'}}});
 const call=(body,token)=>api.handoffHandler(new Request('https://test',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)}));
 return {api,state,call};
}
test('handoff server verifies the app user and never puts session credentials in the issued ticket',async()=>{
 const f=server();
 assert.equal((await f.call({operation:'create',checkout})).status,401);
 assert.equal((await f.call({operation:'create',checkout:{...checkout,account:B}},'app-token')).status,401);
 const response=await f.call({operation:'create',checkout},'app-token'),ticket=await response.json();
 assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(ticket.expiresIn,120);
 assert.match(ticket.code,/^[a-f0-9]{64}$/); assert.notEqual(f.state.stored.p_hash,ticket.code);
 assert.equal(JSON.stringify(ticket).includes('BROWSER'),false);
 const consumed=await f.call({operation:'consume',checkout,code:ticket.code});assert.equal(consumed.status,200);
 assert.equal((await consumed.json()).session.userId,A);
 assert.equal((await f.call({operation:'consume',checkout,code:ticket.code})).status,401);
 assert.equal(f.state.generated,1);
});
test('invalid, unknown, mismatched and MFA handoffs do not mint a browser session',async()=>{
 const f=server();
 assert.equal((await f.call({operation:'consume',checkout,code:'a'.repeat(64)})).status,401);
 assert.equal((await f.call({operation:'consume',checkout,code:'not-a-code'})).status,400);
 f.state.user.factors=[{status:'verified'}];
 assert.equal((await f.call({operation:'create',checkout},'app-token')).status,409);
 assert.equal(f.state.generated,0);
});
