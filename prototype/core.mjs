// Offline protocol prototype, NOT a deployable webhook.
// Call only after request authentication/signature verification. No external API calls.
const waPattern = /^whatsapp:\+[1-9]\d{6,14}$/;
const sidPattern = /^(SM|MM)[a-fA-F0-9]{32}$/;
const requestPattern = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_TEXT = 4000;

export function normalizeTwilio(form, configuredSender) {
  if (!waPattern.test(configuredSender)) throw new Error('invalid sender configuration');
  const read = (key) => typeof form.get === 'function' ? form.get(key) : form[key];
  // Status callbacks and outbound deliveries must never start an AI turn.
  const status = read('MessageStatus') || read('SmsStatus');
  if (status && status !== 'received') return { kind: 'ignore', reason: 'status-callback' };
  const id = read('MessageSid'), from = read('From'), to = read('To');
  if (!sidPattern.test(id || '') || !waPattern.test(from || '') || !waPattern.test(to || ''))
    return { kind: 'ignore', reason: 'invalid-envelope' };
  if (to !== configuredSender || from === to)
    return { kind: 'ignore', reason: 'wrong-direction' };
  const body = read('Body');
  if (typeof body !== 'string' || !body.trim())
    return { kind: 'ignore', reason: 'empty-or-unsupported-message' };
  if (body.length > MAX_TEXT) return { kind: 'ignore', reason: 'too-long' };
  return {
    kind: 'text',
    key: `twilio:${id}`,
    user: from,
    replyTo: from,
    replyFrom: configuredSender,
    text: body.trim()
  };
}

export function normalizeWeb({ requestId, text }, authenticatedUser) {
  // authenticatedUser must be supplied by a verified server session, never request body.
  if (typeof authenticatedUser !== 'string' || !requestPattern.test(authenticatedUser))
    return { kind: 'ignore', reason: 'unauthenticated' };
  if (typeof requestId !== 'string' || !requestPattern.test(requestId))
    return { kind: 'ignore', reason: 'invalid-request-id' };
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT)
    return { kind: 'ignore', reason: 'invalid-text' };
  return {
    kind: 'text',
    key: `web:${authenticatedUser}:${requestId}`,
    user: authenticatedUser,
    replyTo: authenticatedUser,
    text: text.trim()
  };
}

export function extractPlainReply(output) {
  if (typeof output !== 'string' || !output.trim() ||
      output.length > 2400 || /^\s*(\{|\[|\`\`\`(?:json)?)/i.test(output))
    throw new Error('invalid model response; expected plain text');
  return output.trim();
}

// TEST DOUBLE ONLY. Production reserve() MUST be an atomic durable insert with a unique key.
// A failed/ambiguous delivery stays reserved until reconciled. Never automatically resend.
export class MemoryLedger {
  #records = new Map();
  async reserve(key) {
    if (this.#records.has(key)) return false;
    this.#records.set(key, 'reserved');
    return true;
  }
  async mark(key, status) {
    if (!this.#records.has(key)) throw new Error('unreserved turn');
    this.#records.set(key, status);
  }
  status(key) { return this.#records.get(key); }
}

export async function processTurn(event, { ledger, generate, deliver }) {
  if (event.kind !== 'text') return event;
  if (!(await ledger.reserve(event.key))) return { kind: 'duplicate' };
  try {
    const reply = extractPlainReply(await generate(event.text, event.user));
    await ledger.mark(event.key, 'delivery-pending');
    await deliver({ to: event.replyTo, from: event.replyFrom, text: reply });
    await ledger.mark(event.key, 'delivered');
    return { kind: 'delivered' };
  } catch {
    // Cost incurred or delivery may be uncertain. Reconcile manually/through status before retrying.
    await ledger.mark(event.key, 'needs-reconciliation');
    return { kind: 'needs-reconciliation' };
  }
}
