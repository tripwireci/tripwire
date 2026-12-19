import { describe, expect, it, vi } from 'vitest';
import worker, { extractTextBody } from '../src/index.ts';
import { generateLicenceKey, isWellFormedKey, putLicence, type LicenceRecord } from '../src/licences.ts';
import { parseSignatureHeader, signStripePayload, verifyStripeSignature } from '../src/stripe.ts';
import { emailMessage, makeEnv, NOW } from './mocks.ts';

const BASE = 'https://api.tripwireci.com';

async function call(env: ReturnType<typeof makeEnv>, path: string, init?: RequestInit) {
  const res = await worker.fetch(new Request(`${BASE}${path}`, init), env);
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { res, body };
}

async function webhook(env: ReturnType<typeof makeEnv>, event: object, opts: { secret?: string; t?: number } = {}) {
  const raw = JSON.stringify(event);
  const header = await signStripePayload(raw, opts.secret ?? env.STRIPE_WEBHOOK_SECRET, opts.t ?? NOW);
  return call(env, '/webhooks/stripe', { method: 'POST', body: raw, headers: { 'stripe-signature': header } });
}

let counter = 0;
const evt = (type: string, object: Record<string, unknown>) => ({ created: NOW, id: `evt_${++counter}`, type, data: { object } });

function record(overrides: Partial<LicenceRecord> = {}): LicenceRecord {
  return {
    key: 'tw_live_' + 'a'.repeat(32), plan: 'solo', status: 'active', email: 'dev@customer.example',
    customer_id: 'cus_1', subscription_id: 'sub_1', created_at: '2025-05-01T00:00:00Z',
    updated_at: '2025-05-01T00:00:00Z', expires_at: '2025-07-01T00:00:00Z', repo_limit: 10, ...overrides,
  };
}

describe('health and routing', () => {
  it('serves /health and 404s unknown routes', async () => {
    const env = makeEnv();
    expect((await call(env, '/health')).body.ok).toBe(true);
    expect((await call(env, '/nope')).res.status).toBe(404);
  });
});

describe('/verify', () => {
  it('rejects a missing key', async () => {
    const { res } = await call(makeEnv(), '/verify');
    expect(res.status).toBe(400);
  });

  it('reports unknown and malformed keys as invalid', async () => {
    const env = makeEnv();
    for (const key of ['tw_live_' + 'b'.repeat(32), 'garbage']) {
      const { body, res } = await call(env, `/verify?key=${key}`);
      expect(body).toEqual({ valid: false, plan: null, status: 'unknown', expires_at: null, repo_limit: 0 });
      expect(res.headers.get('cache-control')).toContain('max-age=60');
    }
  });

  it('returns plan details for an active key with caching', async () => {
    const env = makeEnv();
    await putLicence(env.LICENCES_KV, record());
    const { body, res } = await call(env, `/verify?key=${record().key}`);
    expect(body).toEqual({ valid: true, plan: 'solo', status: 'active', expires_at: '2025-07-01T00:00:00Z', repo_limit: 10 });
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
  });

  it('treats keys expired beyond the grace period as invalid', async () => {
    const env = makeEnv();
    await putLicence(env.LICENCES_KV, record({ expires_at: '2025-05-20T00:00:00Z' }));
    const { body } = await call(env, `/verify?key=${record().key}`);
    expect(body.valid).toBe(false);
    expect(body.status).toBe('expired');
  });
});

describe('licence keys', () => {
  it('are random and well formed', () => {
    const keys = new Set(Array.from({ length: 200 }, generateLicenceKey));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(isWellFormedKey(k)).toBe(true);
  });
});

describe('Stripe signature verification', () => {
  const body = '{"id":"evt_x"}';
  const secret = 'whsec_abc';

  it('accepts a correct signature', async () => {
    await expect(verifyStripeSignature(body, await signStripePayload(body, secret, NOW), secret, NOW)).resolves.toBeUndefined();
  });

  it('accepts when any of several v1 signatures matches (secret rotation)', async () => {
    const good = parseSignatureHeader(await signStripePayload(body, secret, NOW)).v1[0];
    const header = `t=${NOW},v1=${'0'.repeat(64)},v1=${good}`;
    await expect(verifyStripeSignature(body, header, secret, NOW)).resolves.toBeUndefined();
  });

  it.each([
    ['wrong secret', async () => signStripePayload(body, 'whsec_other', NOW), body, NOW],
    ['modified body', async () => signStripePayload(body, secret, NOW), '{"id":"evt_y"}', NOW],
    ['replayed (too old)', async () => signStripePayload(body, secret, NOW - 301), body, NOW],
    ['from the future', async () => signStripePayload(body, secret, NOW + 301), body, NOW],
    ['malformed header', async () => 'nonsense', body, NOW],
  ])('rejects %s', async (_label, mkHeader, payload, now) => {
    await expect(verifyStripeSignature(payload as string, await (mkHeader as () => Promise<string>)(), secret, now as number)).rejects.toThrow();
  });

  it('webhook endpoint returns 400 on a bad signature and writes nothing', async () => {
    const env = makeEnv();
    const { res } = await webhook(env, evt('checkout.session.completed', { subscription: 'sub_x' }), { secret: 'whsec_wrong' });
    expect(res.status).toBe(400);
    expect(env.LICENCES_KV.store.size).toBe(0);
    const missing = await call(env, '/webhooks/stripe', { method: 'POST', body: '{}' });
    expect(missing.res.status).toBe(400);
  });
});

const subscription = (id: string, lookup_key = "solo") => ({ id, status: "active", items: { data: [{ price: { lookup_key } }] } });
describe('full subscription lifecycle', () => {
  it('checkout -> verify -> updated -> deleted -> revoked', async () => {
    const env = makeEnv();

    // 1. Checkout completes: key issued, stored, emailed.
    const checkout = evt('checkout.session.completed', {
      id: 'cs_1', mode: 'subscription', customer: 'cus_9', payment_status: "paid", subscription: subscription("sub_9"), amount_total: 1200,
      customer_details: { email: 'buyer@customer.example' },
    });
    const r1 = await webhook(env, checkout);
    expect(r1.res.status).toBe(200);
    expect(r1.body).toMatchObject({ received: true, key_issued: true, plan: 'solo' });
    const key = await env.LICENCES_KV.get('sub:sub_9');
    expect(key && isWellFormedKey(key)).toBe(true);
    expect(await env.LICENCES_KV.get('cust:cus_9')).toBe(key);

    const welcome = env.sent[0] as { url: string; body: { to: string[]; subject: string; text: string; html: string } };
    expect(welcome.url).toBe('https://api.resend.com/emails');
    expect(welcome.body.to).toEqual(['buyer@customer.example']);
    expect(welcome.body.text).toContain(key as string);
    const offBrand = new RegExp(`${String.fromCharCode(0x2014)}|\\bAI\\b|\\bbots?\\b|\\bagents?\\b|autonomous`, 'i');
    expect(welcome.body.text + welcome.body.html).not.toMatch(offBrand);

    // Replayed event is idempotent.
    const replay = await webhook(env, checkout);
    expect(replay.body.duplicate).toBe(true);
    expect(env.sent.length).toBe(1);

    // 2. Verify works.
    let v = (await call(env, `/verify?key=${key}`)).body;
    expect(v).toMatchObject({ valid: true, plan: 'solo', status: 'active', repo_limit: 10 });

    // 3. Upgrade to Team with a new period end.
    const periodEnd = NOW + 30 * 86400;
    await webhook(env, evt('customer.subscription.updated', {
      id: 'sub_9', status: 'active', metadata: {},
      items: { data: [{ current_period_end: periodEnd, price: { unit_amount: 3900, lookup_key: 'tripwire_team_monthly' } }] },
    }));
    v = (await call(env, `/verify?key=${key}`)).body;
    expect(v).toMatchObject({ valid: true, plan: 'team', repo_limit: 50 });
    expect(v.expires_at).toBe(new Date(periodEnd * 1000).toISOString().replace('.000Z', 'Z'));

    // 4. Subscription deleted: key revoked.
    const del = await webhook(env, evt('customer.subscription.deleted', { id: 'sub_9', status: 'canceled' }));
    expect(del.body.status).toBe('revoked');
    v = (await call(env, `/verify?key=${key}`)).body;
    expect(v).toMatchObject({ valid: false, status: 'revoked' });
    expect((env.sent[1] as { body: { subject: string } }).body.subject).toContain('deactivated');
  });

  it('invoice.payment_failed revokes, using either invoice shape', async () => {
    for (const invoice of [
      { id: 'in_1', subscription: 'sub_1' },
      { id: 'in_2', parent: { subscription_details: { subscription: 'sub_1' } } },
    ]) {
      const env = makeEnv();
      await putLicence(env.LICENCES_KV, record());
      const r = await webhook(env, evt('invoice.payment_failed', invoice));
      expect(r.body.status).toBe('revoked');
      expect((await call(env, `/verify?key=${record().key}`)).body.valid).toBe(false);
    }
  });

  it('team plan from price; unknown events are ignored', async () => {
    const env = makeEnv({ EMAIL_PROVIDER: 'log' });
    const r = await webhook(env, evt('checkout.session.completed', {
      customer: 'cus_t', mode: "subscription", payment_status: "no_payment_required", subscription: subscription("sub_t", "team"), amount_total: 1, metadata: { plan: 'team' }, customer_email: 'x@customer.example',
    }));
    expect(r.body.plan).toBe('team');
    expect(env.sent.length).toBe(0);
    expect((await webhook(env, evt('charge.refunded', {}))).body.handled).toBe('ignored');
    expect((await webhook(env, evt('customer.subscription.updated', { id: 'sub_unknown', status: 'active' }))).body.handled)
      .toBe('unknown-subscription');
  });

  it('email provider failures do not fail the webhook', async () => {
    const env = makeEnv({ FETCH: (async () => { throw new Error('provider down'); }) as unknown as typeof fetch });
    const r = await webhook(env, evt('checkout.session.completed', {
      customer: 'cus_e', mode: "subscription", payment_status: "paid", subscription: subscription("sub_e"), amount_total: 1200, customer_email: 'e@customer.example',
    }));
    expect(r.res.status).toBe(200);
    expect([...env.LICENCES_KV.store.keys()].some((k) => k.startsWith('email-failed:'))).toBe(true);
  });
});

describe('feed endpoints', () => {
  it('serves the signed bundle from R2 and 503s before first publish', async () => {
    const env = makeEnv();
    expect((await call(env, '/feed/bundle.json')).res.status).toBe(503);
    env.FEED_BUCKET.store.set('bundle.json', '{"schema_version":"1.0"}');
    env.FEED_BUCKET.store.set('bundle.sig', 'c2ln\n');
    const b = await call(env, '/feed/bundle.json');
    expect(b.res.status).toBe(200);
    expect(b.res.headers.get('content-type')).toContain('application/json');
    expect(b.body.schema_version).toBe('1.0');
    expect((await call(env, '/feed/bundle.sig')).body).toBe('c2ln\n');
    const etag = b.res.headers.get('etag') as string;
    const cached = await worker.fetch(new Request(`${BASE}/feed/bundle.json`, { headers: { 'if-none-match': etag } }), env);
    expect(cached.status).toBe(304);
  });

  it('optionally gates raw JSON feeds to Team keys', async () => {
    const env = makeEnv({ FEED_REQUIRE_KEY: 'true' });
    env.FEED_BUCKET.store.set('deprecations.json', '{"entries":[]}');
    env.FEED_BUCKET.store.set('bundle.json', '{}');
    expect((await call(env, '/feed/deprecations.json')).res.status).toBe(401);
    expect((await call(env, '/feed/bundle.json')).res.status).toBe(200);
    await putLicence(env.LICENCES_KV, record({ plan: 'team' }));
    const ok = await call(env, '/feed/deprecations.json', { headers: { authorization: `Bearer ${record().key}` } });
    expect(ok.res.status).toBe(200);
  });
});

describe('support email queue', () => {
  const raw = [
    'From: Dev <dev@customer.example>',
    'Subject: Help',
    'Content-Type: multipart/alternative; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Does the scan upload my code? Price =C2=A3',
    '--b1',
    'Content-Type: text/html',
    '',
    '<p>ignored</p>',
    '--b1--',
  ].join('\r\n');

  it('extracts the plain-text part', () => {
    expect(extractTextBody(raw)).toContain('Does the scan upload my code?');
    expect(extractTextBody('Subject: x\n\nplain body')).toBe('plain body');
  });

  it('queues inbound mail and exposes it to the admin API only', async () => {
    const env = makeEnv();
    await worker.email(emailMessage(raw), env);
    expect([...env.FEED_BUCKET.store.keys()].some((k) => k.startsWith('support/raw/'))).toBe(true);

    expect((await call(env, '/admin/support/queue')).res.status).toBe(401);
    const auth = { authorization: 'Bearer admin-token' };
    const q = await call(env, '/admin/support/queue', { headers: auth });
    expect(q.body.messages).toHaveLength(1);
    expect(q.body.messages[0]).toMatchObject({ from: 'dev@customer.example', subject: 'Help' });

    const ack = await call(env, '/admin/support/ack', {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [q.body.messages[0].id] }),
    });
    expect(ack.body.acked).toBe(1);
    expect((await call(env, '/admin/support/queue', { headers: auth })).body.messages).toHaveLength(0);
  });
});

it('rejects invalid checkouts regardless of metadata and amount', async () => {
  const env = makeEnv();
  for (const invalid of [{ mode: 'payment' }, { payment_status: 'unpaid' }, { subscription: null },
    { subscription: subscription('sub_x', 'other_team') }, { subscription: 'sub_' }]) {
    const result = await webhook(env, evt('checkout.session.completed', {
      mode: 'subscription', payment_status: 'paid', subscription: subscription('sub_x'),
      metadata: { plan: 'team' }, amount_total: 3900, ...invalid,
    }));
    expect(result.body.key_issued).toBe(false);
  }
  expect(env.LICENCES_KV.store.size).toBe(0);
});

it('retrieves the configured subscription price and bounds expiry', async () => {
  const env = makeEnv({ STRIPE_SECRET_KEY: 'test', STRIPE_TEAM_PRICE_ID: 'price_x',
    FETCH: async () => Response.json({ id: 'sub_x', current_period_end: NOW + 3600,
      items: { data: [{ price: { id: 'price_x' } }] } }) });
  const result = await webhook(env, evt('checkout.session.completed', {
    mode: 'subscription', payment_status: 'paid', subscription: 'sub_x',
  }));
  expect(result.body.plan).toBe('team');
  const key = await env.LICENCES_KV.get('sub:sub_x');
  expect(Date.parse((await call(env, '/verify?key=' + key)).body.expires_at)).toBe((NOW + 3600) * 1000);
});

it('claims concurrent retries once and ignores stale updates and reactivation after cancellation', async () => {
  const env = makeEnv();
  const checkout = evt('checkout.session.completed', {
    mode: 'subscription', payment_status: 'paid', subscription: subscription('sub_x'), customer_email: 'x@customer.example',
  });
  await Promise.all([webhook(env, checkout), webhook(env, checkout)]);
  expect(env.sent).toHaveLength(1);
  const key = await env.LICENCES_KV.get('sub:sub_x');
  const verify = async () => (await call(env, '/verify?key=' + key)).body;
  expect(Date.parse((await verify()).expires_at)).toBe((NOW + 31 * 86400) * 1000);
  const cancel = evt('customer.subscription.deleted', { id: 'sub_x' });
  await webhook(env, { ...cancel, created: NOW - 1 });
  expect((await verify()).valid).toBe(true);
  await webhook(env, { ...cancel, id: 'evt_cancel', created: NOW + 2 });
  for (const created of [NOW + 1, NOW + 3]) {
    await webhook(env, { ...evt('customer.subscription.updated', subscription('sub_x')), created });
    expect((await verify()).status).toBe('revoked');
  }
});

it('validates the entire acknowledgement before deleting anything', async () => {
  const env = makeEnv();
  const id = '1748779200000-aaaaaaaa';
  await env.LICENCES_KV.put('support:' + id, '{}');
  for (const ids of [null, id, [], [id, 1], [id, 'bad'], Array(101).fill(id)]) {
    const result = await call(env, '/admin/support/ack', { method: 'POST',
      headers: { authorization: 'Bearer admin-token' }, body: JSON.stringify({ ids }) });
    expect(result.res.status).toBe(400);
  }
  expect(await env.LICENCES_KV.get('support:' + id)).toBe('{}');
  expect((await call(env, '/admin/support/queue', { headers: { authorization: 'Bearer admin-tokex' } })).res.status).toBe(401);
});

describe('Payment Link checkout without a Stripe key', () => {
  const session = { mode: 'subscription', subscription: 'sub_link', payment_status: 'paid' };

  it.each([
    ['solo', { metadata: { plan: 'solo' }, amount_total: 3900, currency: 'gbp' }],
    ['team', { metadata: { plan: 'team' } }],
    ['solo', { amount_total: 1200, currency: 'GBP' }],
    ['team', { amount_total: 3900, currency: 'gbp' }],
  ] as const)('issues %s from %j', async (plan, fields) => {
    const env = makeEnv();
    const result = await webhook(env, evt('checkout.session.completed', { ...session, ...fields }));
    expect(result.body).toMatchObject({ key_issued: true, plan });
  });

  it.each([
    { amount_total: 100, currency: 'gbp' },
    { amount_total: 1200, currency: 'gbp', metadata: { plan: 'Solo' } },
    { amount_total: 3900, currency: 'usd' },
  ])('ignores unresolved plans %j', async fields => {
    const env = makeEnv();
    const result = await webhook(env, evt('checkout.session.completed', { ...session, ...fields }));
    expect(result.body).toMatchObject({ handled: 'ignored', key_issued: false });
    expect(env.LICENCES_KV.store.size).toBe(0);
  });

  it('emails one valid key and extends its expiry at renewal', async () => {
    const env = makeEnv();
    const checkout = evt('checkout.session.completed', {
      ...session, metadata: { plan: 'solo' }, customer_details: { email: 'buyer@customer.example' },
      customer_email: 'billing@customer.example',
    });
    await webhook(env, checkout);
    const key = await env.LICENCES_KV.get('sub:sub_link');
    expect((await webhook(env, checkout)).body.duplicate).toBe(true);
    expect(await env.LICENCES_KV.get('sub:sub_link')).toBe(key);
    expect(env.sent).toHaveLength(1);
    expect(env.sent[0]).toMatchObject({ body: { to: ['buyer@customer.example'], text: expect.stringContaining(key!) } });
    const verify = async () => (await call(env, '/verify?key=' + key)).body;
    expect(await verify()).toMatchObject({ valid: true, status: 'active' });
    expect(Date.parse((await verify()).expires_at)).toBe((NOW + 32 * 86400) * 1000);
    for (const days of [30, 61]) {
      await webhook(env, { ...evt('customer.subscription.updated', {
        ...subscription('sub_link'), current_period_end: NOW + days * 86400,
      }), created: NOW + days });
      expect(Date.parse((await verify()).expires_at)).toBe((NOW + Math.max(32, days) * 86400) * 1000);
    }
  });
});

describe('first payment alert', () => {
  function setup(lookup = false) {
    const tasks: Promise<unknown>[] = [];
    const posts: RequestInit[] = [];
    const env = makeEnv({
      FIRST_PAYMENT_ALERT_SECRET: crypto.randomUUID(),
      FIRST_PAYMENT_ALERT_URL: crypto.randomUUID(),
      STRIPE_SECRET_KEY: lookup ? crypto.randomUUID() : undefined,
      STRIPE_TEAM_PRICE_ID: 'price_x',
      FETCH: async (url, init) => {
        if (url === env.FIRST_PAYMENT_ALERT_URL) posts.push(init!);
        return Response.json({ id: 'sub_x', current_period_end: NOW + 3600,
          items: { data: [{ price: { id: 'price_x' } }] } });
      },
    });
    const event = { ...evt('checkout.session.completed', {
      mode: 'subscription', payment_status: 'paid', subscription: 'sub_x',
      ...(lookup ? {} : { metadata: { plan: 'solo' }, amount_total: 1200, currency: 'gbp',
        customer_email: env.SUPPORT_EMAIL }),
    }), livemode: true };
    async function deliver() {
      const body = JSON.stringify(event);
      const signature = await signStripePayload(body, env.STRIPE_WEBHOOK_SECRET, NOW);
      return worker.fetch(new Request(BASE + '/webhooks/stripe', {
        method: 'POST', body, headers: { 'Stripe-Signature': signature },
      }), env, { waitUntil: task => tasks.push(task) });
    }
    return { env, event, deliver, tasks, posts };
  }

  it.each([true, false])('signs only the first issue with lookup %s', async lookup => {
    const { env, deliver, tasks, posts } = setup(lookup);
    expect(await (await deliver()).json()).toMatchObject({ key_issued: true });
    expect(await (await deliver()).json()).toMatchObject({ duplicate: true });
    await Promise.all(tasks);
    expect(posts).toHaveLength(1);
    const post = posts[0]!;
    expect(post.method).toBe('POST');
    const headers = new Headers(post.headers);
    expect(headers.get('content-type')).toBe('application/json');
    const body = String(post.body);
    await verifyStripeSignature(body, headers.get('stripe-signature'), env.FIRST_PAYMENT_ALERT_SECRET!, NOW);
    expect(JSON.parse(body)).toEqual({
      event: 'checkout.session.completed', livemode: true, licence_id: 'sub_x',
      plan: lookup ? 'team' : 'solo', amount_total: lookup ? null : 1200,
      currency: lookup ? null : 'gbp', customer_email: lookup ? null : env.SUPPORT_EMAIL,
    });
    expect(body).not.toContain(await env.LICENCES_KV.get('sub:sub_x'));
  });

  it.each(['url', 'secret', 'ignored', 'test', 'other'])('skips %s', async reason => {
    const { env, event, deliver, tasks, posts } = setup();
    if (reason === 'url') delete env.FIRST_PAYMENT_ALERT_URL;
    if (reason === 'secret') delete env.FIRST_PAYMENT_ALERT_SECRET;
    if (reason === 'ignored') event.data.object.payment_status = 'unpaid';
    if (reason === 'test') event.livemode = false;
    if (reason === 'other') event.type = 'invoice.created';
    expect((await deliver()).status).toBe(200);
    expect(tasks).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });

  it('responds while delivery is pending', async () => {
    const { env, deliver, tasks } = setup(true);
    const lookup = env.FETCH!;
    env.FETCH = (url, init) => url === env.FIRST_PAYMENT_ALERT_URL ? new Promise<Response>(() => {}) : lookup(url, init);
    expect((await deliver()).status).toBe(200);
    expect(tasks).toHaveLength(1);
  });

  it('handles rejection without a context', async () => {
    const { env, event } = setup(true);
    const lookup = env.FETCH!;
    let started = false;
    env.FETCH = async (url, init) => {
      if (url !== env.FIRST_PAYMENT_ALERT_URL) return lookup(url, init);
      started = true;
      throw new Error();
    };
    expect((await webhook(env, event)).body.key_issued).toBe(true);
    await vi.waitFor(() => expect(started).toBe(true));
  });
});
