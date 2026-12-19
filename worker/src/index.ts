import { revokedEmail, sendEmail, welcomeEmail } from './email.ts';
import type { Env, ExecutionContext, ForwardableEmailMessage } from './env.ts';
import {
  generateLicenceKey,
  getLicence,
  isValid,
  isWellFormedKey,
  kvKeys,
  licenceForSubscription,
  putLicence,
  repoLimit,
  type LicenceRecord,
  type Plan,
} from './licences.ts';
import { timingSafeEqualHex, hmacSha256Hex, signStripePayload, verifyStripeSignature, WebhookSignatureError } from './stripe.ts';

const FEED_FILES: Record<string, { type: string; gated: boolean }> = {
  'bundle.json': { type: 'application/json; charset=utf-8', gated: false },
  'bundle.sig': { type: 'text/plain; charset=utf-8', gated: false },
  'deprecations.json': { type: 'application/json; charset=utf-8', gated: true },
  'licence-flips.json': { type: 'application/json; charset=utf-8', gated: true },
  'public-key.pem': { type: 'text/plain; charset=utf-8', gated: false },
};

function nowMs(env: Env): number {
  return env.NOW_OVERRIDE ? Number(env.NOW_OVERRIDE) * 1000 : Date.now();
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function bearer(req: Request): string {
  const h = req.headers.get('authorization') ?? '';
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
}

// ------------------------------------------------------------------ /verify

async function handleVerify(req: Request, env: Env): Promise<Response> {
  const key = new URL(req.url).searchParams.get('key') ?? bearer(req);
  if (!key) return json({ valid: false, error: 'missing key' }, 400, { 'cache-control': 'no-store' });
  const rec = isWellFormedKey(key) ? await getLicence(env.LICENCES_KV, key) : null;
  if (!rec) {
    return json(
      { valid: false, plan: null, status: 'unknown', expires_at: null, repo_limit: 0 },
      200,
      { 'cache-control': 'private, max-age=60' },
    );
  }
  const valid = isValid(rec, nowMs(env));
  return json(
    {
      valid,
      plan: rec.plan,
      status: valid ? rec.status : rec.status === 'revoked' ? 'revoked' : 'expired',
      expires_at: rec.expires_at,
      repo_limit: rec.repo_limit,
    },
    200,
    { 'cache-control': valid ? 'private, max-age=300' : 'private, max-age=60' },
  );
}

// ------------------------------------------------------------------ feed

async function handleFeed(req: Request, env: Env, name: string): Promise<Response> {
  const meta = FEED_FILES[name];
  if (!meta) return json({ error: 'not found' }, 404);
  if (meta.gated && env.FEED_REQUIRE_KEY === 'true') {
    const key = bearer(req) || new URL(req.url).searchParams.get('key') || '';
    const rec = isWellFormedKey(key) ? await getLicence(env.LICENCES_KV, key) : null;
    if (!rec || !isValid(rec, nowMs(env)) || rec.plan !== 'team') {
      return json({ error: 'a Team licence key is required for this feed' }, 401);
    }
  }
  const obj = await env.FEED_BUCKET.get(name);
  if (!obj) return json({ error: 'feed not published yet' }, 503, { 'retry-after': '300' });
  const etag = obj.httpEtag;
  if (etag && req.headers.get('if-none-match') === etag) return new Response(null, { status: 304 });
  return new Response(obj.body ?? (await obj.text()), {
    headers: {
      'content-type': meta.type,
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
      ...(etag ? { etag } : {}),
    },
  });
}

// ------------------------------------------------------------------ Stripe

interface StripeEvent {
  livemode?: boolean;
  created: number;
  id: string;
  type: string;
  data: { object: Record<string, any> };
}

function periodEnd(sub: Record<string, any>): string | null {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return typeof end === 'number' ? iso(end * 1000) : null;
}

function planFromSubscription(env: Env, sub: Record<string, any>): Plan | null {
  const price = sub.items?.data?.[0]?.price;
  if (!price || sub.items.data.length !== 1) return null;
  if (price.id && price.id === env.STRIPE_TEAM_PRICE_ID) return 'team';
  if (price.id && price.id === env.STRIPE_SOLO_PRICE_ID) return 'solo';
  for (const plan of ['team', 'solo'] as const) {
    if (price.lookup_key === plan || price.lookup_key === `tripwire_${plan}_monthly`) return plan;
  }
  return null;
}

function planFromCheckout(env: Env, session: Record<string, any>): Plan | null {
  const plan = session.metadata?.plan;
  if (plan !== undefined) return plan === 'solo' || plan === 'team' ? plan : null;
  if (typeof session.currency !== 'string' || session.currency.toLowerCase() !== env.CURRENCY.toLowerCase()) return null;
  if (session.amount_total === Number(env.PRICE_SOLO_AMOUNT)) return 'solo';
  if (session.amount_total === Number(env.PRICE_TEAM_AMOUNT)) return 'team';
  return null;
}

function ignored(reason: string) {
  console.warn('Ignoring Stripe event', reason);
  return { handled: 'ignored', key_issued: false };
}

function subscriptionIdFromInvoice(inv: Record<string, any>): string | null {
  const id = inv.subscription ?? inv.parent?.subscription_details?.subscription ?? null;
  return typeof id === 'string' ? id : (id?.id ?? null);
}

async function notify(env: Env, send: () => Promise<unknown>, label: string): Promise<void> {
  try {
    await send();
  } catch (err) {
    // Email failure must never fail the webhook; record it for the triage job.
    await env.LICENCES_KV.put(`email-failed:${label}:${Date.now()}`, String(err), { expirationTtl: 1_209_600 });
  }
}

async function revoke(env: Env, rec: LicenceRecord, reason: string): Promise<LicenceRecord> {
  const updated: LicenceRecord = { ...rec, status: 'revoked', updated_at: iso(nowMs(env)) };
  await putLicence(env.LICENCES_KV, updated);
  if (rec.status !== 'revoked' && rec.email) {
    await notify(env, () => sendEmail(env, revokedEmail(env, rec.email as string)), `revoked-${reason}`);
  }
  return updated;
}

async function sendPaymentAlert(env: Env, url: string, secret: string, event: StripeEvent, rec: LicenceRecord) {
  try {
    const session = event.data.object;
    const body = JSON.stringify({
      event: event.type,
      livemode: true,
      plan: rec.plan,
      amount_total: session.amount_total ?? null,
      currency: session.currency ?? null,
      customer_email: rec.email,
      licence_id: rec.subscription_id,
    });
    const signature = await signStripePayload(body, secret, Math.floor(nowMs(env) / 1000));
    const response = await (env.FETCH ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Stripe-Signature': signature },
      body,
    });
    if (!response.ok) console.error('Payment alert declined', response.status);
  } catch {
    console.error('Payment alert failed');
  }
}

export async function handleStripeEvent(env: Env, event: StripeEvent, ctx?: ExecutionContext): Promise<Record<string, unknown>> {
  const obj = event.data.object;
  const kv = env.LICENCES_KV;
  const now = iso(nowMs(env));

  // Conditional creation is atomic across concurrent deliveries, unlike a KV read followed by a write.
  const claim = async () => Boolean(await env.FEED_BUCKET.put(
    'stripe/events/' + event.id, String(event.created), { onlyIf: { etagDoesNotMatch: '*' } },
  ));
  const duplicate = { duplicate: true, key_issued: false };
  switch (event.type) {
    case 'checkout.session.completed': {
      const subId = typeof obj.subscription === 'string' ? obj.subscription : obj.subscription?.id ?? null;
      const customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id ?? null;
      if (obj.mode !== 'subscription' || typeof subId !== 'string' || !/^sub_[a-zA-Z0-9_]+$/.test(subId)
          || !['paid', 'no_payment_required'].includes(obj.payment_status)) return ignored('invalid checkout');
      if (await licenceForSubscription(kv, subId)) return duplicate;
      let sub = obj.subscription;
      const sessionOnly = typeof sub === 'string' && !env.STRIPE_SECRET_KEY;
      let plan: Plan | null;
      let expiry: string;
      if (sessionOnly) {
        plan = planFromCheckout(env, obj);
        if (!plan) return ignored('unknown plan');
        // Allow time for the first monthly renewal to arrive.
        expiry = iso((event.created + 32 * 86400) * 1000);
      } else {
        if (!sub.items?.data?.[0]?.price || (!periodEnd(sub) && env.STRIPE_SECRET_KEY)) {
          if (!env.STRIPE_SECRET_KEY) return ignored('missing subscription credentials');
          const response = await (env.FETCH ?? fetch)(`https://api.stripe.com/v1/subscriptions/${subId}`, {
            headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY },
          });
          if (!response.ok) {
            console.error('Subscription lookup failed', response.status);
            throw new Error('Subscription lookup failed');
          }
          sub = await response.json();
        }
        if (sub?.id !== subId || (sub.status && !['active', 'trialing'].includes(sub.status)))
          return ignored('invalid subscription');
        plan = planFromSubscription(env, sub);
        if (!plan) return ignored('unknown price');
        expiry = periodEnd(sub) ?? iso(event.created * 1000 + 31 * 86400000);
      }
      if (Date.parse(expiry) <= nowMs(env)) return ignored('expired subscription');
      if (!await claim()) return duplicate;
      const email: string | null = sessionOnly
        ? obj.customer_details?.email || obj.customer_email || null
        : obj.customer_details?.email ?? obj.customer_email ?? null;
      const rec: LicenceRecord = {
        key: generateLicenceKey(),
        plan,
        status: sub.status === 'trialing' ? 'trialing' : 'active',
        last_event_created: event.created,
        email,
        customer_id: customerId,
        subscription_id: subId,
        created_at: now,
        updated_at: now,
        expires_at: expiry,
        repo_limit: repoLimit(env, plan),
      };
      await putLicence(kv, rec);
      if (email) await notify(env, () => sendEmail(env, welcomeEmail(env, email, rec.key, plan)), `welcome-${subId}`);
      const { FIRST_PAYMENT_ALERT_URL: url, FIRST_PAYMENT_ALERT_SECRET: secret } = env;
      if (event.livemode === true && url && secret) {
        const alert = sendPaymentAlert(env, url, secret, event, rec);
        if (ctx) ctx.waitUntil(alert);
        else void alert;
      }
      return { handled: event.type, key_issued: true, plan };
    }

    case 'invoice.payment_failed':
    case 'customer.subscription.deleted':
    case 'customer.subscription.updated': {
      const failed = event.type === 'invoice.payment_failed';
      const subId = failed ? subscriptionIdFromInvoice(obj) : obj.id;
      const rec = subId ? await licenceForSubscription(kv, subId) : null;
      if (!rec) return { handled: 'unknown-subscription' };
      if (rec.cancelled || event.created < (rec.last_event_created ?? 0)) return ignored('stale event');
      if (!await claim()) return duplicate;
      rec.last_event_created = event.created;
      if (failed || event.type === 'customer.subscription.deleted') {
        rec.cancelled = !failed;
        await revoke(env, rec, failed ? 'payment-failed' : 'deleted');
        return { handled: event.type, status: 'revoked' };
      }
      const status = String(obj.status);
      if (['canceled', 'unpaid', 'incomplete_expired'].includes(status)) {
        rec.cancelled = status !== 'unpaid';
        await revoke(env, rec, status);
        return { handled: event.type, status: 'revoked' };
      }
      const mapped = status === 'trialing' ? 'trialing' : status === 'past_due' ? 'past_due' : 'active';
      const plan = planFromSubscription(env, obj) ?? rec.plan;
      const end = periodEnd(obj);
      const shorter = end && rec.expires_at && Date.parse(end) < Date.parse(rec.expires_at);
      await putLicence(kv, {
        ...rec,
        plan,
        status: rec.status === 'revoked' && status !== 'active' ? 'revoked' : mapped,
        expires_at: shorter && plan === rec.plan ? rec.expires_at : end ?? rec.expires_at,
        repo_limit: repoLimit(env, plan),
        updated_at: now,
      });
      return { handled: event.type, status: mapped, plan };
    }

    default:
      return { handled: 'ignored' };
  }
}

async function handleStripeWebhook(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const raw = await req.text();
  try {
    await verifyStripeSignature(raw, req.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET, Math.floor(nowMs(env) / 1000));
  } catch (err) {
    if (err instanceof WebhookSignatureError) return json({ error: err.message }, 400);
    throw err;
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }
  if (!event?.id || !event?.type || !event?.data?.object) return json({ error: 'invalid event' }, 400);
  if (!Number.isSafeInteger(event.created) || event.created <= 0) return json({ error: 'invalid timestamp' }, 400);
  const result = await handleStripeEvent(env, event, ctx);
  return json({ received: true, ...result });
}

// ------------------------------------------------------------------ support queue

async function adminAuthorised(req: Request, env: Env): Promise<boolean> {
  const token = bearer(req);
  if (!env.ADMIN_TOKEN || !token) return false;
  const digest = (value: string) => hmacSha256Hex('admin-token-comparison', value);
  return timingSafeEqualHex(await digest(token), await digest(env.ADMIN_TOKEN));
}

async function listSupport(env: Env): Promise<Response> {
  const { keys } = await env.LICENCES_KV.list({ prefix: 'support:', limit: 100 });
  const messages: unknown[] = [];
  for (const { name } of keys) {
    const raw = await env.LICENCES_KV.get(name);
    if (raw) messages.push(JSON.parse(raw));
  }
  return json({ messages }, 200, { 'cache-control': 'no-store' });
}

async function ackSupport(req: Request, env: Env): Promise<Response> {
  const body = await req.json().catch(() => null) as { ids?: unknown } | null;
  const ids = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 ||
      ids.some(id => typeof id !== 'string' || !/^\d{13}-[a-f0-9]{8}$/.test(id))) {
    return json({ error: 'invalid support IDs' }, 400);
  }
  for (const id of ids) await env.LICENCES_KV.delete(kvKeys.support(id));
  return json({ acked: ids.length });
}

async function readRaw(stream: ReadableStream, limit = 512 * 1024): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  const all = new Uint8Array(Math.min(size, limit));
  let off = 0;
  for (const c of chunks) {
    const take = c.subarray(0, Math.max(0, all.length - off));
    all.set(take, off);
    off += take.length;
  }
  return new TextDecoder().decode(all);
}

/** Best-effort plain-text body extraction from a raw RFC 5322 message. */
export function extractTextBody(raw: string): string {
  const split = raw.search(/\r?\n\r?\n/);
  const headers = split >= 0 ? raw.slice(0, split) : '';
  const body = split >= 0 ? raw.slice(split).trimStart() : raw;
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(headers)?.[1];
  if (!boundary) return body.trim();
  for (const part of body.split(`--${boundary}`)) {
    const sep = part.search(/\r?\n\r?\n/);
    if (sep < 0) continue;
    const ph = part.slice(0, sep);
    if (/content-type:\s*text\/plain/i.test(ph)) {
      let text = part.slice(sep).trim();
      if (/content-transfer-encoding:\s*quoted-printable/i.test(ph)) {
        text = text.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
      }
      return text;
    }
  }
  return body.trim();
}

export async function queueSupportEmail(message: ForwardableEmailMessage, env: Env): Promise<string> {
  const raw = await readRaw(message.raw);
  const id = `${nowMs(env)}-${crypto.randomUUID().slice(0, 8)}`;
  const record = {
    id,
    from: message.from,
    to: message.to,
    subject: message.headers.get('subject') ?? '',
    body: extractTextBody(raw).slice(0, 20_000),
    received_at: iso(nowMs(env)),
  };
  await env.FEED_BUCKET.put(`support/raw/${id}.eml`, raw);
  await env.LICENCES_KV.put(kvKeys.support(id), JSON.stringify(record), { expirationTtl: 2_592_000 });
  return id;
}

// ------------------------------------------------------------------ router

export default {
  async fetch(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && path === '/health') {
        return json({ ok: true, service: 'tripwire-api', time: iso(nowMs(env)) }, 200, { 'cache-control': 'no-store' });
      }
      if (req.method === 'GET' && path === '/verify') return await handleVerify(req, env);
      if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/feed/')) {
        return await handleFeed(req, env, path.slice('/feed/'.length));
      }
      if (req.method === 'POST' && path === '/webhooks/stripe') return await handleStripeWebhook(req, env, ctx);
      if (path.startsWith('/admin/')) {
        if (!await adminAuthorised(req, env)) return json({ error: 'unauthorised' }, 401);
        if (req.method === 'GET' && path === '/admin/support/queue') return await listSupport(env);
        if (req.method === 'POST' && path === '/admin/support/ack') return await ackSupport(req, env);
      }
      return json({ error: 'not found' }, 404);
    } catch {
      return json({ error: 'internal error' }, 500);
    }
  },

  async email(message: ForwardableEmailMessage, env: Env, _ctx?: ExecutionContext): Promise<void> {
    await queueSupportEmail(message, env);
  },
};
