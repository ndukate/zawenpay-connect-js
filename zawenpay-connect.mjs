// SDK serveur ZawenConnect pour JavaScript (Node 18+, sans dépendance) : place de marché, vendeurs reliés, ventes avec commission, remboursements.
// À utiliser côté serveur uniquement : la clé de plateforme pk_… ne doit jamais atteindre un navigateur ni une application mobile. Les clés V1 (sk_…) sont refusées par cette API.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export class ZawenConnectError extends Error {
  constructor(message, { status = 0, code = null } = {}) { super(message); this.name = 'ZawenConnectError'; this.status = status; this.code = code; }
}

const b64url = (buf) => buf.toString('base64url');
// PKCE (S256) pour la liaison d'un vendeur : gardez `verifier` côté serveur, envoyez `challenge` à createOnboardingSession(), puis échangez le code avec exchangeCode().
export function pkcePair() {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()), method: 'S256' };
}

const qs = (p) => { const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== null)); return q.size ? `?${q}` : ''; };
const intOk = (n, what) => { if (!Number.isSafeInteger(n) || n < 1) throw new ZawenConnectError(`${what} : entier en unités mineures (1/100, USD comme CDF)`); };

export class ZawenConnect {
  constructor(platformKey, { baseUrl = 'https://zawenpay.com', timeoutMs = 20000, retries = 2, fetch: f = globalThis.fetch } = {}) {
    if (typeof platformKey !== 'string' || !/^pk_(live|test)_[\w-]{8,}$/.test(platformKey)) throw new ZawenConnectError('clé de plateforme invalide : attendue pk_live_… ou pk_test_…');
    Object.defineProperty(this, '_key', { value: platformKey, enumerable: false }); // jamais sérialisée ni affichée par console.log
    this.baseUrl = baseUrl.replace(/\/+$/, ''); this.timeoutMs = timeoutMs; this.retries = retries; this._fetch = f;
  }

  async _call(method, path, { body, headers = {}, retry = false } = {}) {
    let last;
    for (let i = 0; i <= (retry ? this.retries : 0); i++) {
      try {
        const res = await this._fetch(this.baseUrl + path, { method, signal: AbortSignal.timeout(this.timeoutMs),
          headers: { authorization: `Bearer ${this._key}`, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return data;
        last = new ZawenConnectError(String(data.error || data.message || `HTTP ${res.status}`).replace(this._key, '[clé]'), { status: res.status, code: data.code ?? null });
        if (res.status < 500) throw last; // erreur définitive : jamais réessayée
      } catch (e) { if (e instanceof ZawenConnectError && e.status && e.status < 500) throw e; last = e instanceof ZawenConnectError ? e : new ZawenConnectError('connexion impossible ou délai dépassé'); }
    }
    throw last;
  }

  // --- Liaison d'un vendeur ---
  createOnboardingSession({ redirectUrl, state, codeChallenge }) {
    return this._call('POST', '/v2/connect/onboarding-sessions', { body: { redirect_url: redirectUrl, state, ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: 'S256' } : {}) } });
  }
  exchangeCode({ code, codeVerifier }) { return this._call('POST', '/v2/connect/oauth/token', { body: { code, code_verifier: codeVerifier } }); }
  getAccount(id) { return this._call('GET', `/v2/connect/accounts/${encodeURIComponent(id)}`, { retry: true }); }
  getCapabilities(id) { return this._call('GET', `/v2/connect/accounts/${encodeURIComponent(id)}/capabilities`, { retry: true }); }
  disconnectAccount(id) { return this._call('POST', `/v2/connect/accounts/${encodeURIComponent(id)}/disconnect`, { body: {} }); }

  // --- Ventes : un devis (frais et répartition figés), puis un paiement qui s'appuie sur ce devis ---
  async createQuote({ connectedAccountId, amountMinor, currency, method, feePayer, commissionRuleId, reference }) {
    intOk(amountMinor, 'amountMinor');
    return this._call('POST', '/v2/connect/payment-quotes', { body: { connected_account_id: connectedAccountId, amount_minor: amountMinor, currency, method, fee_payer: feePayer, commission_rule_id: commissionRuleId, reference } });
  }
  getQuote(id) { return this._call('GET', `/v2/connect/payment-quotes/${encodeURIComponent(id)}`, { retry: true }); }
  // Idempotency-Key obligatoire : fixée UNE fois par appel, un réessai réseau rejoue la même vente.
  createPayment({ quoteId, connectedAccountId, phone }, { idempotencyKey = randomUUID() } = {}) {
    return this._call('POST', '/v2/connect/payments', { retry: true, headers: { 'idempotency-key': idempotencyKey }, body: { quote_id: quoteId, connected_account_id: connectedAccountId, phone } });
  }
  getPayment(id) { return this._call('GET', `/v2/connect/payments/${encodeURIComponent(id)}`, { retry: true }); }
  // `id` d'une allocation : « <paiement>:merchant_net » ou « <paiement>:platform_fee » (état et preuve du versement).
  getAllocation(id) { return this._call('GET', `/v2/connect/allocations/${encodeURIComponent(id).replace(/%3A/gi, ':')}`, { retry: true }); }
  listSettlements({ cursor, limit } = {}) { return this._call('GET', `/v2/connect/settlements${qs({ cursor, limit })}`, { retry: true }); }
  // Parcourt tous les versements, page après page.
  async *settlements({ limit } = {}) {
    let cursor;
    do { const page = await this.listSettlements({ cursor, limit }); yield* page.data; cursor = page.next_cursor; } while (cursor);
  }

  // --- Remboursements (approuvés par ZawenPay) ---
  async requestRefund({ paymentId, amountMinor, reason }, { idempotencyKey = randomUUID() } = {}) {
    intOk(amountMinor, 'amountMinor');
    return this._call('POST', '/v2/connect/refunds', { retry: true, headers: { 'idempotency-key': idempotencyKey }, body: { payment_id: paymentId, amount_minor: amountMinor, reason } });
  }
  getRefund(id) { return this._call('GET', `/v2/connect/refunds/${encodeURIComponent(id)}`, { retry: true }); }
  listRefunds({ paymentId } = {}) { return this._call('GET', `/v2/connect/refunds${qs({ payment_id: paymentId })}`, { retry: true }); }
  cancelRefund(id) { return this._call('POST', `/v2/connect/refunds/${encodeURIComponent(id)}/cancel`, { body: {} }); }

  // --- Rapports ---
  summary({ from, to, currency } = {}) { return this._call('GET', `/v2/connect/reports/summary${qs({ from, to, currency })}`, { retry: true }); }
  // Relevé de la commission de la plateforme : format json par défaut (pdf, csv, xlsx : utilisez l'URL directement avec votre clé).
  statement({ from, to, currency } = {}) { return this._call('GET', `/v2/connect/reports/statement${qs({ from, to, currency })}`, { retry: true }); }
}

// Vérifie un événement Connect : signature HMAC-SHA256 de « <t>.<corps brut> » avec le secret de notification de la plateforme, comparaison à temps constant, horodatage récent.
// `rawBody` = corps TEL QUE REÇU. Retourne l'événement décodé ({ id, event, created_at, data }). Dédoublonnez sur `event.id` ou sur l'en-tête X-Delivery-Id (un rejeu renvoie les mêmes).
// L'événement est un avis : relisez l'état par getPayment() avant d'agir.
export function verifyEvent(rawBody, signatureHeader, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  const parts = Object.fromEntries(String(signatureHeader || '').split(',').map((p) => p.trim().split('=')));
  const ts = Number(parts.t);
  if (!Number.isInteger(ts) || !parts.v1) throw new ZawenConnectError('signature absente ou mal formée');
  if (Math.abs(now / 1000 - ts) > toleranceSec) throw new ZawenConnectError('horodatage hors tolérance (rejeu possible)');
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new ZawenConnectError('signature invalide');
  return JSON.parse(rawBody);
}
