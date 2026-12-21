import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTwilio, normalizeWeb, extractPlainReply, MemoryLedger, processTurn } from './core.mjs';

const sender='whatsapp:+12025550101', client='whatsapp:+12025550102';
const base={MessageSid:'SM'+'a'.repeat(32), From:client, To:sender, Body:'  My puppy jumps!  '};
const event = normalizeTwilio(new URLSearchParams(base),sender);
test('incoming form maps exact body and reply direction', () => {
  assert.equal(event.kind,'text');
  assert.equal(event.text,'My puppy jumps!');
  assert.equal(event.replyTo,client);
  assert.equal(event.replyFrom,sender);
});
test('status callbacks never produce a turn', () => {
  assert.equal(normalizeTwilio({...base,MessageStatus:'delivered'},sender).reason,'status-callback');
});
test('received SmsStatus is accepted', () => {
  assert.equal(normalizeTwilio({...base,SmsStatus:'received'},sender).kind,'text');
});
test('empty body or unsupported media ignored', () => {
  for (const Body of ['', '   ', undefined])
    assert.equal(normalizeTwilio({...base,Body},sender).reason,'empty-or-unsupported-message');
});
test('malformed SID or whatsapp prefix rejected', () => {
  assert.equal(normalizeTwilio({...base,MessageSid:'bad'},sender).reason,'invalid-envelope');
  assert.equal(normalizeTwilio({...base,From:'+12025550102'},sender).reason,'invalid-envelope');
});
test('wrong destination or same From/To rejected', () => {
  assert.equal(normalizeTwilio({...base,From:sender},sender).reason,'wrong-direction');
  assert.equal(normalizeTwilio({...base,To:'whatsapp:+12025550103'},sender).reason,'wrong-direction');
});
test('excessively long input rejected', () => {
  assert.equal(normalizeTwilio({...base,Body:'a'.repeat(4001)},sender).reason,'too-long');
});
test('web users cannot spoof another account by sharing a request id', () => {
  const a=normalizeWeb({requestId:'request1',text:'Hello'},'testuser1');
  const b=normalizeWeb({requestId:'request1',text:'Hello'},'testuser2');
  assert.equal(a.kind,'text'); assert.notEqual(a.key,b.key);
  assert.equal(normalizeWeb({requestId:'request1',text:'Hello'},null).reason,'unauthenticated');
});
test('raw object, JSON text, empty and oversize replies fail closed', () => {
  for (const output of [{answer:'hi'},'{"answer":"hi"}','   ','a'.repeat(2401)])
    assert.throws(()=>extractPlainReply(output), /invalid model response/);
  assert.equal(extractPlainReply(' Reward calm behavior. '),'Reward calm behavior.');
});
test('simultaneous repeated event invokes generator and delivery only once', async () => {
  let generated=0, delivered=0;
  const deps={ledger:new MemoryLedger(),generate:async()=>{generated++; return 'Reward calm behavior.';},
    deliver:async(msg)=>{delivered++;assert.equal(msg.to,client);assert.equal(msg.from,sender);}};
  const results=await Promise.all(Array.from({length:20},()=>processTurn(event,deps)));
  assert.equal(generated,1);assert.equal(delivered,1);
  assert.equal(results.filter(r=>r.kind==='duplicate').length,19);
  assert.equal(deps.ledger.status(event.key),'delivered');
});
test('ambiguous delivery failure does not trigger another automatic send', async () => {
  let attempts=0;
  const deps={ledger:new MemoryLedger(),generate:async()=> 'Hello',deliver:async()=>{attempts++;throw Error('timeout');}};
  assert.equal((await processTurn(event,deps)).kind,'needs-reconciliation');
  assert.equal((await processTurn(event,deps)).kind,'duplicate');
  assert.equal(attempts,1);
});
test('invalid response is never delivered', async () => {
  let attempts=0;
  const deps={ledger:new MemoryLedger(),generate:async()=>({output:'raw object'}),deliver:async()=>{attempts++;}};
  assert.equal((await processTurn(event,deps)).kind,'needs-reconciliation');
  assert.equal(attempts,0);
});
