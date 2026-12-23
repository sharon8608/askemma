// Regression examples derived from the two legacy Make exports.
// No exported credentials, webhooks, connection identifiers, or customer data.
// Legacy predicate reconstruction is intentionally limited to the exported
// route conditions; this is not an emulation of Make execution or error handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessLedger, routeIncoming } from './access-ledger.mjs';
import { normalizeTwilio } from './core.mjs';

const now=1_800_000_000_000, day=86_400_000;
const customer='whatsapp:+12025550102', sender='whatsapp:+12025550101';
const record=(status,count=1)=>({Phone:customer,PaidStatus:status,MessageCount:count});
function legacyMatches(body, records) {
  const r=records[0]??{}, text=body.toUpperCase(), s=String(r.PaidStatus??'').toUpperCase();
  return [
    [79,text.includes('PAID30T')],
    [84,text.includes('PAID30')&&!text.includes('PAID30T')],
    [82,text.includes('PAID7')],
    [14,records.length>0&&s==='PAID'],
    [3,r.Phone!==undefined&&r.PaidStatus==='Unpaid'&&r.MessageCount<4],
    [66,r.Phone===undefined],
    [99,records.length>0&&s==='UNPAID'&&r.MessageCount>=4]
  ].filter(([,matches])=>matches).map(([id])=>id);
}
test('legacy payment status YES has no ordinary chat route',()=>{
  assert.deepEqual(legacyMatches('My dog pulls',[record('YES')]),[]);
});
test('legacy PAID7 overlaps free chat and multiple old codes can match together',()=>{
  assert.deepEqual(legacyMatches('PAID7',[record('Unpaid')]),[82,3]);
  assert.deepEqual(legacyMatches('PAID7 PAID30T',[record('Unpaid')]),[79,82,3]);
  assert.deepEqual(legacyMatches('PAID7',[]),[82,66]);
});
test('legacy paid chat ignores expired PaidUntil and uses first duplicate record',()=>{
  assert.deepEqual(legacyMatches('Hello',[{...record('Paid'),PaidUntil:'2000-01-01'},record('Unpaid')]),[14]);
});
test('legacy checkout prefix duplicates international plus sign',()=>{
  const checkout='+12025550102';
  assert.equal('whatsapp:+'+checkout,'whatsapp:++12025550102');
  assert.equal(normalizeTwilio({MessageSid:'SM'+'b'.repeat(32),From:'whatsapp:+'+checkout,To:sender,Body:'Hi'},sender).kind,'ignore');
});
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'emma-make-regression-'));
  const ledger=new AccessLedger(join(dir,'ledger.db'));
  t.after(()=>{ledger.close();rmSync(dir,{recursive:true,force:true});});
  const replies=[];let calls=0;
  const deps={ledger,generate:async()=>{calls++;return 'Reward calm behavior.'},deliver:async m=>{replies.push(m);}};
  const event=(c,Body)=>normalizeTwilio({MessageSid:'SM'+c.repeat(32),From:customer,To:sender,SmsStatus:'received',Body},sender);
  return {ledger,replies,deps,event,calls:()=>calls};
}
test('corrected unpaid routing: old PAID commands cannot activate, invoke AI, or send multiple replies',async t=>{
  const f=fixture(t);
  const bodies=['PAID7','PAID30','PAID30T','PAID7 PAID30T','START'];
  for (let i=0;i<bodies.length;i++) {
    const e=f.event(String(i),bodies[i]);
    assert.equal((await routeIncoming(e,f.deps,now)).kind,'delivered');
    assert.equal((await routeIncoming(e,f.deps,now)).kind,'duplicate');
    assert.equal(f.ledger.activeAccess(customer,now).kind,'no-active-access');
  }
  assert.equal(f.calls(),0);assert.equal(f.replies.length,bodies.length);
});
test('corrected verified purchase: sale replay does not grant more, expiration is exact, messages deduplicate',async t=>{
  const f=fixture(t);
  const purchase=f.ledger.recordVerifiedPurchase({saleId:'synthetic-sale',plan:'7days'});
  assert.deepEqual(f.ledger.recordVerifiedPurchase({saleId:'synthetic-sale',plan:'7days'}),{kind:'duplicate',state:'pending'});
  const e=f.event('a','ACTIVATE '+purchase.token);
  await Promise.all(Array.from({length:5},()=>routeIncoming(e,f.deps,now)));
  assert.equal(f.replies.length,1);
  assert.equal(f.ledger.activeAccess(customer,now).expiresAt,now+7*day);
  await routeIncoming(f.event('b','My dog pulls'),f.deps,now+7*day-1);
  await routeIncoming(f.event('c','My dog pulls'),f.deps,now+7*day);
  assert.equal(f.calls(),1);assert.equal(f.replies.length,3);
});
test('corrected outbound callback never reaches coach, even after verified purchase',async t=>{
  const f=fixture(t);
  const purchase=f.ledger.recordVerifiedPurchase({saleId:'synthetic-sale',plan:'30days'});
  f.ledger.activate({token:purchase.token,identity:customer,now});
  const callback=normalizeTwilio({MessageSid:'SM'+'a'.repeat(32),From:customer,To:sender,SmsStatus:'delivered',Body:'test'},sender);
  assert.equal((await routeIncoming(callback,f.deps,now)).kind,'ignore');
  assert.equal(f.calls(),0);assert.equal(f.replies.length,0);
});
