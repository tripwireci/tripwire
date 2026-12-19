import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { Bundle } from './types.ts';

/** DER prefix for an Ed25519 SubjectPublicKeyInfo wrapping a raw 32-byte key. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignatureError';
  }
}

export function loadPublicKey(input: string): KeyObject {
  const text = input.trim();
  if (!text) throw new SignatureError('No public key configured: cannot verify the feed bundle.');
  let key: KeyObject;
  if (text.includes('BEGIN PUBLIC KEY')) {
    key = createPublicKey(text);
  } else if (/^[0-9a-fA-F]{64}$/.test(text)) {
    key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(text, 'hex')]),
      format: 'der',
      type: 'spki',
    });
  } else {
    throw new SignatureError('Public key must be PEM or 64 hex characters.');
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new SignatureError(`Public key is ${key.asymmetricKeyType}, expected ed25519.`);
  }
  return key;
}

export function verifySignature(data: Buffer, signatureB64: string, key: KeyObject): boolean {
  const sig = Buffer.from(signatureB64.trim(), 'base64');
  if (sig.length !== 64) return false;
  try {
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
}

/**
 * Verify the detached Ed25519 signature over the exact bundle bytes and only
 * then parse them. Nothing from an unverified bundle is ever trusted.
 */
export function verifyAndParse(data: Buffer, signatureB64: string, key: KeyObject): Bundle {
  if (!verifySignature(data, signatureB64, key)) {
    throw new SignatureError('Feed bundle signature is invalid. Refusing to use unverified data.');
  }
  const parsed = JSON.parse(data.toString('utf8')) as Bundle;
  if (
    !parsed ||
    typeof parsed.generated_at !== 'string' ||
    !Array.isArray(parsed.deprecations) ||
    !Array.isArray(parsed.licence_flips)
  ) {
    throw new SignatureError('Feed bundle has an unexpected shape.');
  }
  if (!String(parsed.schema_version ?? '').startsWith('1.')) {
    throw new SignatureError(`Unsupported bundle schema version ${parsed.schema_version}.`);
  }
  parsed.last_verified ??= {};
  return parsed;
}
