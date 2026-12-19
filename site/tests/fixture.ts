import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '../src/config.ts';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Writes a data dir shaped like the pipeline output, built from fixtures/feed.json. */
export function makeDataDir(chain = false): string {
  const feed = JSON.parse(readFileSync(join(REPO_ROOT, 'fixtures', 'feed.json'), 'utf8'));
  if (chain) feed.deprecations[1].replacement = feed.deprecations[0].model_id;
  const dir = mkdtempSync(join(tmpdir(), 'tripwire-site-data-'));
  mkdirSync(dir, { recursive: true });
  const generated_at = '2025-06-01T06:30:00Z';
  const last_verified = { openai: '2025-06-01T06:00:00Z', licence_flips: '2025-06-01T03:00:00Z' };
  const bundle = { schema_version: '1.0', generated_at, last_verified, deprecations: feed.deprecations, licence_flips: feed.licence_flips };
  const bytes = Buffer.from(canonical(bundle));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(join(dir, 'bundle.json'), bytes);
  writeFileSync(join(dir, 'bundle.sig'), `${sign(null, bytes, privateKey).toString('base64')}\n`);
  writeFileSync(join(dir, 'public-key.pem'), publicKey.export({ format: 'pem', type: 'spki' }).toString());
  writeFileSync(join(dir, 'deprecations.json'), JSON.stringify({ schema_version: '1.0', generated_at, last_verified, entries: feed.deprecations }, null, 2));
  writeFileSync(join(dir, 'licence-flips.json'), JSON.stringify({ schema_version: '1.0', generated_at, last_verified: last_verified.licence_flips, entries: feed.licence_flips }, null, 2));
  return dir;
}
