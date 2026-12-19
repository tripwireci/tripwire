import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bundle } from '../src/types.ts';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function fixtureBundle(overrides: Partial<Bundle> = {}): Bundle {
  const feed = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures', 'feed.json'), 'utf8'));
  return {
    schema_version: '1.0',
    generated_at: '2025-05-31T06:00:00Z',
    last_verified: { openai: '2025-05-31T06:00:00Z' },
    deprecations: feed.deprecations,
    licence_flips: feed.licence_flips,
    ...overrides,
  };
}

export interface SignedFixture {
  dir: string;
  bundlePath: string;
  sigPath: string;
  publicKeyPem: string;
  publicKeyHex: string;
  privateKey: KeyObject;
  bytes: Buffer;
  signature: string;
}

export function writeSignedBundle(bundle: Bundle = fixtureBundle(), dir?: string): SignedFixture {
  const out = dir ?? mkdtempSync(join(tmpdir(), 'tripwire-bundle-'));
  mkdirSync(out, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const bytes = Buffer.from(canonicalJson(bundle), 'utf8');
  const signature = sign(null, bytes, privateKey).toString('base64');
  const bundlePath = join(out, 'bundle.json');
  const sigPath = join(out, 'bundle.sig');
  writeFileSync(bundlePath, bytes);
  writeFileSync(sigPath, `${signature}\n`);
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return {
    dir: out, bundlePath, sigPath, publicKeyPem, privateKey, bytes, signature,
    publicKeyHex: der.subarray(der.length - 32).toString('hex'),
  };
}
