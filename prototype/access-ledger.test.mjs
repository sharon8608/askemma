import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessLedger, gatedTurn, routeIncoming } from './access-ledger.mjs';
import { normalizeTwilio, processTurn } from './core.mjs';

const T=1_800_000_000_000, DAY=86_400_000;
const client='whatsapp:+12025550102', other='whatsapp:+12025550103', sender='whatsapp:+12025550101';
const newEvent=(char='a')=>normalizeTwilio({MessageSid:'SM'+char.repeat(32),From:client,To:sender,Body:'Test message'},sender);
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'emma-test-'));
  const file=join(dir,'test.db');const instances=[];
  const open=()=>{const db=new AccessLedger(file);instances.push(db);return db;};
  t.after(()=>{for (const db of instances) { try{db.close()}catch{} } rmSync(dir,{recursive:true,force:true});});
  return {open};
}
function paid(db, plan='7days', id='sale-test-1') {return db.recordVerifiedPurchase({saleId:id,plan});}
test('unpaid identity never runs generation or delivery',async t=>{
  const {open}=fixture(t),ledger=open();let n=0;
  const result=await gatedTurn(newEvent(),{ledger,generate:async()=>{n++;return 'Hello'},deliver:async()=>{n++;}},T);
  assert.equal(result.kind,'no-active-access');assert.equal(n,0);
});
test('START or invalid token cannot unlock paid access',t=>{
  const {open}=fixture(t),db=open();
  for(const token of ['START','fake','a'.repeat(43)])assert.equal(db.activate({identity:client,token,now:T}).kind,'invalid');
  assert.equal(db.activeAccess(client,T).kind,'no-active-access');
});
test('verified purchase remains pending, and repeated payment cannot mint a second token',t=>{
  const {open}=fixture(t),db=open(),p=paid(db);
  assert.equal(p.kind,'pending');assert.equal(p.token.length,43);
  assert.equal(db.activeAccess(client,T).kind,'no-active-access');
  assert.deepEqual(paid(open()),{kind:'duplicate',state:'pending'});
  assert.throws(()=>paid(db,'30days'),/conflict/);
  assert.throws(()=>paid(db,'free-test','sale-test-2'),/unknown/);
});
test('activation binds precisely one identity and expires exactly after seven days',t=>{
  const {open}=fixture(t),db=open(),{token}=paid(db);
  assert.deepEqual(db.activate({token,identity:client,now:T}),{kind:'activated',expiresAt:T+7*DAY});
  assert.deepEqual(open().activate({token,identity:client,now:T+DAY}),{kind:'already-active',expiresAt:T+7*DAY});
  assert.equal(db.activate({token,identity:other,now:T}).kind,'invalid');
  assert.equal(db.activeAccess(other,T).kind,'no-active-access');
  assert.equal(db.activeAccess(client,T-1).kind,'no-active-access');
  assert.equal(db.activeAccess(client,T+7*DAY-1).kind,'active');
  assert.equal(db.activeAccess(client,T+7*DAY).kind,'no-active-access');
  assert.equal(db.activate({token,identity:client,now:T+7*DAY}).kind,'expired');
});
test('30 days and custom grant only 30 days of chat',t=>{
  const {open}=fixture(t),db=open();
  for(const plan of ['30days','custom']){
    const {token}=paid(db,plan,'sale-'+plan);
    assert.equal(db.activate({token,identity:client,now:T}).expiresAt,T+30*DAY);
  }
});
test('refund revokes access immediately, even after restart',t=>{
  const {open}=fixture(t),db=open(),{token}=paid(db);
  db.activate({token,identity:client,now:T});
  open().revokeVerifiedSale('sale-test-1');
  assert.equal(db.activeAccess(client,T).kind,'no-active-access');
  db.close();
  const reopened=open();
  assert.equal(reopened.activate({token,identity:client,now:T}).kind,'invalid');
  assert.equal(paid(reopened).kind,'revoked');
});
test('out-of-order refund prevents late activation',t=>{
  const {open}=fixture(t),db=open();db.revokeVerifiedSale('sale-test-1');
  assert.equal(paid(db).kind,'revoked');
});
test('two database handles claim one event, persists after reopening',async t=>{
  const {open}=fixture(t),a=open(),b=open();const event=newEvent();
  const {token}=paid(a);a.activate({token,identity:client,now:T});
  let generated=0,sent=0;
  const deps=ledger=>({ledger,generate:async()=>{generated++;return 'Use gentle rewards.'},deliver:async()=>{sent++;}});
  const results=await Promise.all(Array.from({length:20},(_,i)=>gatedTurn(event,deps(i%2?a:b),T)));
  assert.equal(generated,1);assert.equal(sent,1);
  assert.equal(results.filter(r=>r.kind==='duplicate').length,19);
  a.close();b.close();
  const reopened=open();
  assert.equal(reopened.status(event.key),'delivered');
  assert.equal((await gatedTurn(event,deps(reopened),T)).kind,'duplicate');
  assert.equal(sent,1);
});
test('ambiguous response persists across restart; no blind retry',async t=>{
  const {open}=fixture(t),a=open(),event=newEvent('b');let sent=0;
  const deps=ledger=>({ledger,generate:async()=> 'Hi',deliver:async()=>{sent++;throw Error('timeout')}});
  assert.equal((await processTurn(event,deps(a))).kind,'needs-reconciliation');
  a.close();
  assert.equal((await processTurn(event,deps(open()))).kind,'duplicate');
  assert.equal(sent,1);
});
test('reserved event after a simulated crash cannot be reacquired',async t=>{
  const {open}=fixture(t),a=open(),event=newEvent('c');
  assert.equal(await a.reserve(event.key),true);a.close();
  const b=open();assert.equal(b.status(event.key),'reserved');assert.equal(await b.reserve(event.key),false);
});
test('revoked or expired access does not run paid coach',async t=>{
  const {open}=fixture(t),ledger=open(),{token}=paid(ledger);
  ledger.activate({token,identity:client,now:T});let n=0;
  const deps={ledger,generate:async()=>{n++;return 'Hi'},deliver:async()=>{n++;}};
  assert.equal((await gatedTurn(newEvent(),deps,T+7*DAY)).kind,'no-active-access');
  ledger.revokeVerifiedSale('sale-test-1');
  assert.equal((await gatedTurn(newEvent(),deps,T)).kind,'no-active-access');
  assert.equal(n,0);
});
test('router intercepts START and activation instead of sending them to AI, even on replay',async t=>{
  const {open}=fixture(t),ledger=open(),{token}=paid(ledger);let generated=0;const replies=[];
  const deps={ledger,generate:async()=>{generated++;return 'A safe training tip.'},deliver:async m=>{replies.push(m.text);}};
  const evt=(char,Body)=>normalizeTwilio({MessageSid:'SM'+char.repeat(32),From:client,To:sender,Body},sender);
  const start=evt('a','START'),invalid=evt('b','ACTIVATE fake'),activation=evt('c','ACTIVATE '+token);
  await routeIncoming(start,deps,T);
  await routeIncoming(invalid,deps,T);
  assert.equal(ledger.activeAccess(client,T).kind,'no-active-access');
  const results=await Promise.all(Array.from({length:10},()=>routeIncoming(activation,deps,T)));
  assert.equal(results.filter(x=>x.kind==='delivered').length,1);
  assert.equal(ledger.activeAccess(client,T).kind,'active');
  assert.equal(generated,0);assert.equal(replies.length,3);
  assert.ok(replies.every(reply=>!reply.includes(token)));
  await routeIncoming(evt('d','My dog pulls'),deps,T);
  assert.equal(generated,1); assert.equal(replies.length,4);
  await routeIncoming(evt('e','My dog pulls'),deps,T+7*DAY);
  assert.equal(generated,1); assert.equal(replies.length,5);
});
