const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, loadTS, A, B } = require('./helpers/runtime.cjs');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs');
const R = '33333333-3333-4333-8333-333333333333';
const L = '44444444-4444-4444-8444-444444444444';
async function seeded() {
  const db = await fixture();
  await db.exec(`set role authenticated;set request.jwt.claim.sub='${A}';select app_sync_profile();reset role;set request.jwt.claim.sub='';
    insert into auth.identities values('apple-sub','${A}','email');
    insert into auth.sessions(user_id) values('${A}');
    insert into storage.objects(bucket_id,name,owner_id) values('binventory-storage','${A}/items/a.jpg','${A}'),('binventory-storage','${B}/items/b.jpg','${B}'),('binventory-storage','items/legacy.jpg',null),('binventory-storage','items/shared.jpg',null);
    insert into account_legacy_storage values('binventory-storage','items/legacy.jpg','${A}'),('binventory-storage','items/shared.jpg','${A}'),('binventory-storage','items/shared.jpg','${B}');
    insert into billing_payment_customers(actor,stripe_customer_id) values('${A}','cus_A');
    insert into shared_access(id,"ownerUserId","grantedUserId") values('share-a','${A}','${B}'),('share-b','${B}','${A}');
    insert into copilot_chats(id,"userId",title) values('chat-a','${A}','Private chat');
    select billing_credit_tokens('${A}','test-deletion-receipt','test',100);
    insert into item_sales(item_id,owner_id,actor,item_name,quantity,unit_price) values('secret','${B}','${A}','Retained other owner',1,1);`);
  return db;
}
const remove = (db, apple = null) => db.query('select account_delete($1,$2,$3) id', [A, R, apple]);
const count = async (db, table) => Number((await db.query(`select count(*) n from ${table}`)).rows[0].n);

test('deletes Auth and owned data atomically, preserves another owner, queues external cleanup only', async () => {
  const db = await seeded();
  try {
    await remove(db);
    assert.equal((await db.query('select id from auth.users')).rows[0].id, B);
    assert.equal(await count(db,'auth.identities'),0);
    assert.equal(await count(db,'auth.sessions'),0);
    for (const table of ['users','subscriptions','copilot_chats','billing_receipts','billing_payment_customers','shared_access']) assert.equal(await count(db,table),0,table);
    assert.equal((await db.query('select id from items')).rows[0].id,'secret');
    assert.equal((await db.query('select actor from item_sales')).rows[0].actor,null);
    const tasks=(await db.query('select kind,payload from account_deletion_tasks order by id')).rows;
    assert.deepEqual(tasks.map(t=>t.kind).sort(),['storage','storage','stripe']);
    assert.ok(tasks.some(t=>t.payload.name==='items/legacy.jpg'));
    assert.ok(!tasks.some(t=>t.payload.name==='items/shared.jpg'));
    assert.equal(await count(db,'storage.objects'),4,'SQL must not delete Storage metadata');
    assert.equal((await remove(db)).rows[0].id,R,'idempotent transaction');
    assert.equal(await count(db,'account_deletion_tasks'),3);
    await assert.rejects(db.exec(`insert into user_tokens(id,tokens) values('${A}',999)`),/ACCOUNT_DELETED/);
    await assert.rejects(db.exec(`insert into storage.objects(bucket_id,name) values('binventory-storage','${A}/late.jpg')`),/ACCOUNT_DELETED/);
  } finally { await db.close(); }
});

test('a failure at the LAST Auth delete rolls back inventory, balances, sessions, profile and outbox', async () => {
  const db = await seeded();
  try {
    const tables=['auth.users','auth.sessions','auth.identities','users','bins','items','locations','shared_access','subscriptions','billing_receipts','copilot_chats','account_legacy_storage'];
    const before=await Promise.all(tables.map(t=>count(db,t)));
    await db.exec(`create function fail_last_delete() returns trigger language plpgsql as $$begin raise exception 'TEST_LAST_STEP'; end$$;
      create trigger fail_last_delete before delete on auth.users for each row execute function fail_last_delete();`);
    await assert.rejects(remove(db),/TEST_LAST_STEP/);
    assert.deepEqual(await Promise.all(tables.map(t=>count(db,t))),before);
    assert.equal(await count(db,'account_deletions'),0);
    assert.equal(await count(db,'account_deletion_tasks'),0);
    assert.equal(Number((await db.query('select billing_token_balance($1) balance',[A])).rows[0].balance),100);
  } finally { await db.close(); }
});

test('unprivileged callers cannot delete another account or read cleanup credentials', async () => {
  const db = await seeded();
  try {
    await db.exec(`set role authenticated;set request.jwt.claim.sub='${B}'`);
    await assert.rejects(remove(db),/permission denied/);
    await assert.rejects(db.query('select * from account_deletion_tasks'),/permission denied/);
    await db.exec('reset role');
    assert.equal(await count(db,'auth.users'),2);
    await remove(db);
    await db.exec(`set role authenticated;set request.jwt.claim.sub='${A}'`);
    assert.equal((await db.query('select account_is_active() active')).rows[0].active,false);
  } finally { await db.close(); }
});

test('active checkout and missing Apple revocation token fail without deleting anything', async () => {
  const db = await seeded();
  try {
    await db.exec(`insert into billing_checkout_locks values('${A}','${L}',now()+interval '1 minute')`);
    await assert.rejects(remove(db),/ACCOUNT_CHECKOUT_BUSY/);
    await db.exec(`delete from billing_checkout_locks;update auth.identities set provider='apple'`);
    await assert.rejects(remove(db),/ACCOUNT_APPLE_REQUIRED/);
    assert.equal(await count(db,'account_deletions'),0);
    await remove(db,{ciphertext:'encrypted',iv:'iv',actor:A});
    assert.equal((await db.query("select count(*) n from account_deletion_tasks where kind='apple'")).rows[0].n,1);
  } finally { await db.close(); }
});

test('failed provider tasks persist, leases prevent double claim, successful retry clears payloads', async () => {
  const db = await seeded();
  try {
    await remove(db);
    const task=(await db.query('select account_deletion_claim($1) task',[L])).rows[0].task;
    await assert.rejects(db.query('select account_deletion_finish($1,$2)',[task.id,R]),/ACCOUNT_LEASE_LOST/);
    await db.query('select account_deletion_finish($1,$2,$3)',[task.id,L,'ACCOUNT_STRIPE_RETRY']);
    const pending=(await db.query('select * from account_deletion_tasks where id=$1',[task.id])).rows[0];
    assert.equal(pending.attempts,1);assert.equal(pending.last_error,'ACCOUNT_STRIPE_RETRY');assert.ok(pending.payload.customer);
    assert.equal((await db.query('select completed_at from account_deletions')).rows[0].completed_at,null);
    await db.exec('update account_deletion_tasks set next_attempt_at=now()');
    while (true) {
      const t=(await db.query('select account_deletion_claim($1) task',[L])).rows[0].task;
      if(!t)break;
      await db.query('select account_deletion_finish($1,$2)',[t.id,L]);
    }
    assert.equal(await count(db,'account_deletion_tasks'),0);
    assert.ok((await db.query('select completed_at from account_deletions')).rows[0].completed_at);
  } finally { await db.close(); }
});

test('legacy video backfill maps complete jobs, remains idempotent and preserves other owners', async () => {
  const db = await seeded();
  try {
    await db.exec(`insert into video_processing_jobs(id,"userId") values('job-a','${A}'),('job-b','${B}');
      insert into storage.objects(bucket_id,name) values('binventory-storage','video_processing/job-a/frame1.jpg'),('binventory-storage','video_processing/job-a/frame2.jpg'),('binventory-storage','video_processing/job-b/frame1.jpg'),('binventory-storage','video_processing/unknown/frame1.jpg');`);
    const migration=fs.readFileSync('supabase/migrations/202612090003_account_deletion_legacy_media.sql','utf8');
    await db.exec(migration); await db.exec(migration);
    assert.equal((await db.query("select count(*) n from account_legacy_storage where name like 'video_processing/%'")).rows[0].n,3);
    await remove(db);
    const paths=(await db.query("select payload->>'name' path from account_deletion_tasks where kind='storage'")).rows.map(r=>r.path);
    assert.ok(paths.includes('video_processing/job-a/frame1.jpg'));assert.ok(paths.includes('video_processing/job-a/frame2.jpg'));
    assert.ok(!paths.includes('video_processing/job-b/frame1.jpg'));assert.ok(!paths.includes('video_processing/unknown/frame1.jpg'));
  } finally { await db.close(); }
});

function server(db, env = {}, fetcher = async()=>{throw Error('Unexpected external request');}) {
  return loadTS('supabase/functions/_shared/account-deletion-server.ts', {'https://esm.sh/@supabase/supabase-js@2.109.0':{createClient:()=>db}},
    {fetch:fetcher,Deno:{env:{get:n=>({SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'private',ACCOUNT_DELETION_WORKER_SECRET:'worker',...env}[n])}}});
}
test('gateway-independent authentication rejects anonymous deletion, invalid JWTs and forged worker secrets', async () => {
  let mutations=0;
  const db={auth:{getUser:async()=>({error:{message:'invalid JWT'},data:{user:null}})},rpc:async()=>{mutations++;throw Error('must not mutate');}};
  const handler=server(db).accountDeletionHandler;
  const call=(body,authorization)=>handler(new Request('https://test',{method:'POST',headers:authorization?{Authorization:authorization}:{},body:JSON.stringify(body)}));
  assert.equal((await call({operation:'delete',receipt:R,confirm:'DELETE'})).status,401);
  assert.equal((await call({operation:'delete',receipt:R,confirm:'DELETE'},'Bearer forged-token')).status,401);
  assert.equal((await call({operation:'work'})).status,401);
  assert.equal((await call({operation:'work'},'Bearer public-anon-key')).status,401);
  assert.equal((await call({operation:'work'},'Bearer user-jwt')).status,401);
  assert.equal(mutations,0);
});
test('handler binds deletion to verified JWT, rejects old auth, and has no provider effects before commit', async () => {
  let calls=[];
  const db={auth:{getUser:async()=>({data:{user:{id:A,identities:[]}}})},rpc:async(name,args)=>{calls.push({name,args});return {error:{message:'injected SQL failure'}};}};
  const {accountDeletionHandler}=server(db);
  const token = time => 'a.'+Buffer.from(JSON.stringify({amr:[{method:'password',timestamp:time}]})).toString('base64url')+'.signature';
  const request = time => new Request('https://test',{method:'POST',headers:{Authorization:`Bearer ${token(time)}`},body:JSON.stringify({operation:'delete',receipt:R,confirm:'DELETE',actor:B})});
  assert.equal((await accountDeletionHandler(request(1))).status,409);assert.equal(calls.length,0);
  assert.equal((await accountDeletionHandler(request(Date.now()/1000))).status,503);
  assert.equal(calls[0].args.p_actor,A);assert.equal(calls[0].name,'account_delete');
});
test('Apple client secrets use the expected app and encrypted cleanup tokens are not stored in cleartext', async () => {
  const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const pem=Buffer.from(await webcrypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
  const env={APPLE_SIGN_IN_PRIVATE_KEY:`-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`,APPLE_SIGN_IN_KEY_ID:'key',APPLE_SIGN_IN_TEAM_ID:'team',ACCOUNT_DELETION_ENCRYPTION_KEY:Buffer.alloc(32,9).toString('base64')};
  const mod=server({},env);
  const jwt=await mod.appleClientSecret('com.navarroapps.boxbin');
  const [h,p,s]=jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(p,'base64url')).sub,'com.navarroapps.boxbin');
  assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pair.publicKey,Buffer.from(s,'base64url'),Buffer.from(h+'.'+p)),true);
  const encrypted=await mod.sealApple({token:'super-secret'},A);
  assert.ok(!JSON.stringify(encrypted).includes('super-secret'));
});
