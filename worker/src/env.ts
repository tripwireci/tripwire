// Minimal structural types for the Cloudflare bindings we use, so the Worker
// compiles and tests run without the full workers type package.

export interface KVNamespace {
  get(key: string, type?: 'text'): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    keys: { name: string }[];
    list_complete: boolean;
    cursor?: string;
  }>;
}

export interface R2ObjectBody {
  body: ReadableStream | null;
  httpEtag: string;
  uploaded: Date;
  text(): Promise<string>;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: string | ArrayBuffer | Uint8Array, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<unknown>;
}

export interface ForwardableEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream;
  readonly rawSize: number;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  FIRST_PAYMENT_ALERT_URL?: string;
  FIRST_PAYMENT_ALERT_SECRET?: string;
  LICENCES_KV: KVNamespace;
  FEED_BUCKET: R2Bucket;
  SITE_URL: string;
  API_URL: string;
  SUPPORT_EMAIL: string;
  FROM_EMAIL: string;
  EMAIL_PROVIDER: string;
  PRICE_SOLO_AMOUNT: string;
  PRICE_TEAM_AMOUNT: string;
  CURRENCY: string;
  SOLO_REPO_LIMIT: string;
  TEAM_REPO_LIMIT: string;
  FEED_REQUIRE_KEY: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_SOLO_PRICE_ID?: string;
  STRIPE_TEAM_PRICE_ID?: string;
  STRIPE_WEBHOOK_SECRET: string;
  EMAIL_API_KEY?: string;
  ADMIN_TOKEN?: string;
  /** Test hook: overrides the clock (unix seconds). */
  NOW_OVERRIDE?: string;
  /** Test hook: replaces global fetch for outbound email. */
  FETCH?: typeof fetch;
}
