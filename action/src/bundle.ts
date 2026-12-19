import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Bundle } from './types.ts';
import { loadPublicKey, SignatureError, verifyAndParse } from './verify.ts';

declare const __TRIPWIRE_PUBLIC_KEY__: string;

/** Public key embedded at build time from data/public-key.pem. */
export const EMBEDDED_PUBLIC_KEY: string =
  typeof __TRIPWIRE_PUBLIC_KEY__ !== 'undefined' ? __TRIPWIRE_PUBLIC_KEY__ : '';

export function signatureUrlFor(bundleUrl: string): string {
  const u = new URL(bundleUrl);
  u.pathname = u.pathname.endsWith('.json') ? u.pathname.replace(/\.json$/, '.sig') : `${u.pathname}.sig`;
  return u.toString();
}

export interface LoadOptions {
  bundleUrl: string;
  bundlePath: string;
  publicKey: string;
  licenceKey?: string;
  fetchImpl?: typeof fetch;
}

async function fetchBytes(url: string, fetchImpl: typeof fetch, licenceKey?: string): Promise<Buffer> {
  const headers: Record<string, string> = {};
  if (licenceKey) headers.authorization = `Bearer ${licenceKey}`;
  const res = await fetchImpl(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The public-key input may be PEM text, 64 hex characters, or a path to a file holding either. */
export function resolvePublicKeyInput(input: string): string {
  const v = input.trim();
  if (!v || v.includes('BEGIN PUBLIC KEY') || /^[0-9a-fA-F]{64}$/.test(v)) return v;
  return existsSync(v) ? readFileSync(v, 'utf8') : v;
}

export async function loadVerifiedBundle(opts: LoadOptions): Promise<{ bundle: Bundle; source: string }> {
  const key = loadPublicKey(resolvePublicKeyInput(opts.publicKey) || EMBEDDED_PUBLIC_KEY);
  let data: Buffer;
  let sig: string;
  let source: string;
  if (opts.bundlePath) {
    const path = resolve(opts.bundlePath);
    data = readFileSync(path);
    const sigPath = path.endsWith('.json') ? path.replace(/\.json$/, '.sig') : join(dirname(path), 'bundle.sig');
    sig = readFileSync(sigPath, 'utf8');
    source = path;
  } else {
    const fetchImpl = opts.fetchImpl ?? fetch;
    data = await fetchBytes(opts.bundleUrl, fetchImpl, opts.licenceKey);
    sig = (await fetchBytes(signatureUrlFor(opts.bundleUrl), fetchImpl, opts.licenceKey)).toString('utf8');
    source = opts.bundleUrl;
  }
  if (!sig.trim()) throw new SignatureError('Feed bundle signature is empty.');
  return { bundle: verifyAndParse(data, sig, key), source };
}
