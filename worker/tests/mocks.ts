import type { Env, ForwardableEmailMessage, KVNamespace, R2Bucket, R2ObjectBody } from '../src/env.ts';

export class MemoryKV implements KVNamespace {
  store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
  async list(options: { prefix?: string; limit?: number } = {}) {
    const keys = [...this.store.keys()]
      .filter((k) => k.startsWith(options.prefix ?? ''))
      .sort()
      .slice(0, options.limit ?? 1000)
      .map((name) => ({ name }));
    return { keys, list_complete: true };
  }
}

export class MemoryR2 implements R2Bucket {
  store = new Map<string, string>();
  async get(key: string): Promise<R2ObjectBody | null> {
    const v = this.store.get(key);
    if (v === undefined) return null;
    return { body: null, httpEtag: `"etag-${v.length}"`, uploaded: new Date(0), text: async () => v };
  }
  async put(key: string, value: string | ArrayBuffer | Uint8Array, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<unknown> {
    if (options?.onlyIf.etagDoesNotMatch === "*" && this.store.has(key)) return null;
    this.store.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value));
    return {};
  }
}

export const NOW = 1_748_779_200; // 2025-06-01T12:00:00Z

export function makeEnv(overrides: Partial<Env> = {}): Env & { LICENCES_KV: MemoryKV; FEED_BUCKET: MemoryR2; sent: unknown[] } {
  const sent: unknown[] = [];
  const env = {
    LICENCES_KV: new MemoryKV(),
    FEED_BUCKET: new MemoryR2(),
    SITE_URL: 'https://tripwireci.com',
    API_URL: 'https://api.tripwireci.com',
    SUPPORT_EMAIL: 'support@tripwireci.com',
    FROM_EMAIL: 'Tripwire <hello@tripwireci.com>',
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: 're_test',
    PRICE_SOLO_AMOUNT: '1200',
    PRICE_TEAM_AMOUNT: '3900',
    CURRENCY: 'gbp',
    SOLO_REPO_LIMIT: '10',
    TEAM_REPO_LIMIT: '50',
    FEED_REQUIRE_KEY: 'false',
    STRIPE_WEBHOOK_SECRET: 'whsec_test_secret',
    ADMIN_TOKEN: 'admin-token',
    NOW_OVERRIDE: String(NOW),
    FETCH: (async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
    sent,
    ...overrides,
  };
  return env as Env & { LICENCES_KV: MemoryKV; FEED_BUCKET: MemoryR2; sent: unknown[] };
}

export function emailMessage(raw: string, from = 'dev@customer.example', subject = 'Help'): ForwardableEmailMessage {
  const bytes = new TextEncoder().encode(raw);
  return {
    from,
    to: 'support@tripwireci.com',
    headers: new Headers({ subject }),
    raw: new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    }),
    rawSize: bytes.byteLength,
  };
}
