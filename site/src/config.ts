import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface PlanConfig {
  label: string;
  price: string;
  repoLimit: number;
}

export interface SiteConfig {
  brand: string;
  domain: string;
  siteUrl: string;
  apiUrl: string;
  supportEmail: string;
  actionRef: string;
  checkout: { solo: string; team: string };
  plans: { free: PlanConfig; solo: PlanConfig; team: PlanConfig };
  refundWindowDays: number;
}

type Env = Record<string, string | undefined>;

/** Load config/tripwire.json; TRIPWIRE_DOMAIN and friends override it. */
export function loadConfig(env: Env = process.env, path = join(REPO_ROOT, 'config', 'tripwire.json')): SiteConfig {
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const domain = env.TRIPWIRE_DOMAIN || raw.domain || 'tripwireci.com';
  const derived = Boolean(env.TRIPWIRE_DOMAIN);
  const pick = (envName: string, key: string, fallback: string): string =>
    env[envName] || (derived ? fallback : raw[key] || fallback);
  return {
    brand: raw.brand || 'Tripwire',
    domain,
    siteUrl: pick('TRIPWIRE_SITE_URL', 'siteUrl', `https://${domain}`).replace(/\/+$/, ''),
    apiUrl: pick('TRIPWIRE_API_URL', 'apiUrl', `https://api.${domain}`).replace(/\/+$/, ''),
    supportEmail: pick('TRIPWIRE_SUPPORT_EMAIL', 'supportEmail', `support@${domain}`),
    actionRef: env.TRIPWIRE_ACTION_REF || raw.actionRef || 'tripwireci/tripwire@v1',
    checkout: {
      solo: env.TRIPWIRE_CHECKOUT_SOLO || raw.checkout?.solo || `https://checkout.${domain}/solo`,
      team: env.TRIPWIRE_CHECKOUT_TEAM || raw.checkout?.team || `https://checkout.${domain}/team`,
    },
    plans: {
      free: raw.plans?.free ?? { label: 'Free Public', price: '£0', repoLimit: 0 },
      solo: raw.plans?.solo ?? { label: 'Solo', price: '£12/mo', repoLimit: 10 },
      team: raw.plans?.team ?? { label: 'Team', price: '£39/mo', repoLimit: 50 },
    },
    refundWindowDays: Number(raw.refundWindowDays ?? 30),
  };
}
