import type { Env, KVNamespace } from './env.ts';

export type Plan = 'solo' | 'team';
export type LicenceStatus = 'active' | 'trialing' | 'past_due' | 'revoked';

export interface LicenceRecord {
  key: string;
  plan: Plan;
  status: LicenceStatus;
  email: string | null;
  customer_id: string | null;
  subscription_id: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  last_event_created?: number;
  cancelled?: boolean;
  repo_limit: number;
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** 32 characters drawn uniformly from a 62-symbol alphabet (about 190 bits). */
export function generateLicenceKey(): string {
  const out: string[] = [];
  while (out.length < 32) {
    const bytes = crypto.getRandomValues(new Uint8Array(48));
    for (const b of bytes) {
      if (b < 248 && out.length < 32) out.push(ALPHABET[b % 62]);
    }
  }
  return `tw_live_${out.join('')}`;
}

export function isWellFormedKey(key: string): boolean {
  return /^tw_(live|test)_[A-Za-z0-9]{32}$/.test(key);
}

export function repoLimit(env: Env, plan: Plan): number {
  return Number(plan === 'team' ? env.TEAM_REPO_LIMIT || 50 : env.SOLO_REPO_LIMIT || 10);
}

export const kvKeys = {
  licence: (key: string) => `licence:${key}`,
  subscription: (id: string) => `sub:${id}`,
  customer: (id: string) => `cust:${id}`,
  event: (id: string) => `event:${id}`,
  support: (id: string) => `support:${id}`,
};

export async function getLicence(kv: KVNamespace, key: string): Promise<LicenceRecord | null> {
  const raw = await kv.get(kvKeys.licence(key));
  return raw ? (JSON.parse(raw) as LicenceRecord) : null;
}

export async function putLicence(kv: KVNamespace, rec: LicenceRecord): Promise<void> {
  await kv.put(kvKeys.licence(rec.key), JSON.stringify(rec));
  if (rec.subscription_id) await kv.put(kvKeys.subscription(rec.subscription_id), rec.key);
  if (rec.customer_id) await kv.put(kvKeys.customer(rec.customer_id), rec.key);
}

export async function licenceForSubscription(kv: KVNamespace, subId: string): Promise<LicenceRecord | null> {
  const key = await kv.get(kvKeys.subscription(subId));
  return key ? getLicence(kv, key) : null;
}

/** Renewal webhooks can lag the period end slightly; keep keys working meanwhile. */
export const EXPIRY_GRACE_MS = 3 * 86_400_000;

export function isValid(rec: LicenceRecord, nowMs: number): boolean {
  if (rec.status === 'revoked') return false;
  return !!rec.expires_at && Date.parse(rec.expires_at) + EXPIRY_GRACE_MS >= nowMs;
}
