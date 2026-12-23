// Offline reference implementation. No network, no real payment or message data.
// TRUST BOUNDARY: recordVerifiedPurchase and revokeVerifiedSale must ONLY be
// called by an authenticated server adapter after independently verifying Gumroad.
// activate must ONLY receive the identity authenticated by the transport/session.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';

const DAY = 86_400_000;
const PLANS = Object.freeze({'7days':7,'30days':30,'custom':30});
const salePattern = /^[A-Za-z0-9=_-]{1,160}$/;
const waPattern = /^whatsapp:\+[1-9]\d{6,14}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hash = token => createHash('sha256').update(token).digest('hex');

function validateSale(id) {
  if (typeof id !== 'string' || !salePattern.test(id)) throw new TypeError('invalid sale identifier');
}
function validateTime(time) {
  if (!Number.isSafeInteger(time) || time < 0 || time > 8e15) throw new TypeError('invalid timestamp');
}
function validatePhone(identity) {
  if (typeof identity !== 'string' || !waPattern.test(identity)) throw new TypeError('unverified/invalid WhatsApp identity');
}

export class AccessLedger {
  #db;
  constructor(path) {
    if (!path || path === ':memory:') throw new Error('persistent database path required');
    this.#db = new DatabaseSync(path);
    this.#db.exec(`PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS inbound_event (
        message_key TEXT PRIMARY KEY, status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS purchase (
        sale_id TEXT PRIMARY KEY, plan TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('pending', 'active', 'revoked')),
        identity TEXT, starts_at INTEGER, expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS purchase_identity ON purchase(identity);
      CREATE TABLE IF NOT EXISTS revoked_sale (
        sale_id TEXT PRIMARY KEY
      );`);
  }
  close() { this.#db.close(); }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.#db.exec('COMMIT'); return result; }
    catch (err) { this.#db.exec('ROLLBACK'); throw err; }
  }
  async reserve(key) {
    if (typeof key !== 'string' || key.length < 1 || key.length > 400) throw new TypeError('invalid message key');
    return this.#db.prepare("INSERT INTO inbound_event VALUES (?, 'reserved') ON CONFLICT(message_key) DO NOTHING").run(key).changes === 1;
  }
  async mark(key, status) {
    const allowed = {'delivery-pending':['reserved'],delivered:['delivery-pending'],'needs-reconciliation':['reserved','delivery-pending']};
    const prev = this.status(key);
    if (!Object.hasOwn(allowed,status) || !allowed[status].includes(prev)) throw new Error('invalid event transition');
    const changed = this.#db.prepare('UPDATE inbound_event SET status=? WHERE message_key=? AND status=?').run(status,key,prev);
    if (changed.changes !== 1) throw new Error('concurrent event transition');
  }
  status(key) { return this.#db.prepare('SELECT status FROM inbound_event WHERE message_key=?').get(key)?.status; }

  recordVerifiedPurchase({saleId, plan}) {
    validateSale(saleId);
    if (!Object.hasOwn(PLANS,plan)) throw new TypeError('unknown verified product');
    return this.#transaction(() => {
      if (this.#db.prepare('SELECT 1 FROM revoked_sale WHERE sale_id=?').get(saleId)) return {kind:'revoked'};
      const old=this.#db.prepare('SELECT plan,state FROM purchase WHERE sale_id=?').get(saleId);
      if (old) {
        if (old.plan!==plan) throw new Error('verified purchase conflict');
        return {kind:'duplicate',state:old.state};
      }
      // Send token once via separately verified purchaser email; never log it.
      // An interrupted email delivery requires an authenticated, explicit rotation/recovery flow.
      const token = randomBytes(32).toString('base64url');
      this.#db.prepare("INSERT INTO purchase(sale_id,plan,token_hash,state) VALUES(?,?,?,'pending')").run(saleId,plan,hash(token));
      return {kind:'pending',token};
    });
  }

  activate({token, identity, now=Date.now()}) {
    validatePhone(identity); validateTime(now);
    if (typeof token !== 'string' || !tokenPattern.test(token)) return {kind:'invalid'};
    return this.#transaction(() => {
      const p=this.#db.prepare('SELECT * FROM purchase WHERE token_hash=?').get(hash(token));
      if (!p || p.state==='revoked') return {kind:'invalid'};
      if (p.state==='active') {
        return p.identity===identity
          ? {kind:p.expires_at>now?'already-active':'expired',expiresAt:p.expires_at}
          : {kind:'invalid'};
      }
      // Reference policy: access starts at successful first activation. Existing passes
      // are independent; renewal/stacking and token recovery require a product decision.
      const expiresAt=now+PLANS[p.plan]*DAY;
      this.#db.prepare("UPDATE purchase SET state='active',identity=?,starts_at=?,expires_at=? WHERE sale_id=?").run(identity,now,expiresAt,p.sale_id);
      return {kind:'activated',expiresAt};
    });
  }

  activeAccess(identity, now=Date.now()) {
    validatePhone(identity); validateTime(now);
    const p=this.#db.prepare("SELECT plan,expires_at FROM purchase WHERE identity=? AND state='active' AND starts_at<=? AND expires_at>? ORDER BY expires_at DESC LIMIT 1").get(identity,now,now);
    return p ? {kind:'active',plan:p.plan,expiresAt:p.expires_at} : {kind:'no-active-access'};
  }

  revokeVerifiedSale(saleId) {
    validateSale(saleId);
    return this.#transaction(() => {
      // Tombstone handles refund arriving ahead of sale notification.
      this.#db.prepare('INSERT INTO revoked_sale VALUES (?) ON CONFLICT(sale_id) DO NOTHING').run(saleId);
      this.#db.prepare("UPDATE purchase SET state='revoked' WHERE sale_id=?").run(saleId);
      return {kind:'revoked'};
    });
  }
}

// No AI or Twilio call for an unpaid/expired user; an adapter may send exactly
// one verified activation/help response using the same event ledger.
export async function gatedTurn(event, deps, now=Date.now()) {
  if (event.kind !== 'text') return event;
  if (deps.ledger.activeAccess(event.user,now).kind!=='active') return {kind:'no-active-access'};
  const {processTurn} = await import('./core.mjs');
  return processTurn(event,deps);
}

// One mutually exclusive path per inbound message. Mock transport only;
// production must authenticate the webhook, rate-limit unauthenticated traffic,
// verify WhatsApp eligibility and implement bounded, durable budget counters.
export async function routeIncoming(event, deps, now=Date.now()) {
  if (event.kind !== 'text') return event;
  const {processTurn}=await import('./core.mjs');
  return processTurn(event,{
    ...deps,
    generate: async (text,identity) => {
      const command=text.trim();
      if (/^ACTIVATE(?:\s|$)/i.test(command)) {
        const token=command.split(/\s+/)[1];
        const activated=deps.ledger.activate({token,identity,now});
        if (activated.kind==='activated'||activated.kind==='already-active')
          return 'Your Ask Emma access is active. How can I help you and your dog today?';
        if (activated.kind==='expired') return 'This access has expired. Please contact Ask Emma support.';
        return 'I could not verify that activation code. Please check your purchase instructions or contact support.';
      }
      const access=deps.ledger.activeAccess(identity,now);
      if (/^START$/i.test(command)) {
        return access.kind==='active'
          ? 'Your Ask Emma access is active. How can I help you and your dog today?'
          : 'Welcome to Ask Emma! If you have purchased access, send ACTIVATE followed by your private activation code. Never send payment card details.';
      }
      if (access.kind!=='active') return 'You do not have active access yet. Send START for help.';
      return deps.generate(text,identity);
    }
  });
}
