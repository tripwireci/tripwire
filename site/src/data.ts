import { loadPublicKey, verifyAndParse } from '../../action/src/verify.ts';
import { resolveReplacements } from '../../action/src/replacements.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DeprecationEntry {
  provider: string;
  model_id: string;
  shutdown_date: string;
  deprecated_date?: string | null;
  replacement?: string | null;
  source_url: string;
  notes?: string | null;
}

export interface LicenceFlipEntry {
  ecosystem: 'npm' | 'pypi' | 'crates';
  package: string;
  from_version: string;
  to_version: string;
  from_licence: string;
  to_licence: string;
  detected_date: string;
  severity: 'high' | 'medium' | 'info';
  source_url: string;
  notes?: string | null;
}

export interface SiteData {
  deprecations: DeprecationEntry[];
  licenceFlips: LicenceFlipEntry[];
  generatedAt: string;
  seedProviders?: string[];
  lastVerified: Record<string, string>;
  files: { bundle: Buffer; sig: string; publicKeyPem: string | null; publicKeyHex: string | null };
}

export const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini / Vertex',
  aws_bedrock: 'AWS Bedrock',
  azure_openai: 'Azure OpenAI',
  mistral: 'Mistral',
  cohere: 'Cohere',
};

export const ECOSYSTEM_LABELS: Record<string, string> = { npm: 'npm', pypi: 'PyPI', crates: 'crates.io' };

export function loadData(dataDir: string): SiteData {
  const bundleBytes = readFileSync(join(dataDir, 'bundle.json'));
  const sig = readFileSync(join(dataDir, 'bundle.sig'), 'utf8');
  const publicKeyPem = readFileSync(join(dataDir, 'public-key.pem'), 'utf8');
  const key = loadPublicKey(publicKeyPem);
  const bundle = verifyAndParse(bundleBytes, sig, key);
  const deprecations = resolveReplacements(bundle.deprecations, new Date().toISOString().slice(0, 10)).sort(
    (a: DeprecationEntry, b: DeprecationEntry) =>
      a.shutdown_date.localeCompare(b.shutdown_date) || a.provider.localeCompare(b.provider) || a.model_id.localeCompare(b.model_id),
  );
  const licenceFlips = [...bundle.licence_flips].sort(
    (a: LicenceFlipEntry, b: LicenceFlipEntry) =>
      b.detected_date.localeCompare(a.detected_date) || a.package.localeCompare(b.package),
  );
  return {
    deprecations,
    licenceFlips,
    seedProviders: bundle.seed_providers ?? [],
    generatedAt: bundle.generated_at,
    lastVerified: bundle.last_verified ?? {},
    files: {
      bundle: bundleBytes,
      sig,
      publicKeyPem,
      publicKeyHex: key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
    },
  };
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function modelSlug(e: DeprecationEntry): string {
  return `${slugify(e.provider)}-${slugify(e.model_id)}`;
}

export function licenceSlug(e: { ecosystem: string; package: string }): string {
  return `${slugify(e.ecosystem)}-${slugify(e.package)}`;
}

export function eventSlug(e: LicenceFlipEntry): string {
  return licenceSlug(e) + '/' + encodeURIComponent(e.to_version);
}
