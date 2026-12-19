import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadVerifiedBundle, signatureUrlFor } from '../src/bundle.ts';
import { loadPublicKey, SignatureError, verifyAndParse, verifySignature } from '../src/verify.ts';
import { writeSignedBundle } from './helpers.ts';

describe('Ed25519 bundle verification', () => {
  const fx = writeSignedBundle();

  it('accepts a valid signature with a PEM key', () => {
    const bundle = verifyAndParse(fx.bytes, fx.signature, loadPublicKey(fx.publicKeyPem));
    expect(bundle.deprecations.length).toBe(13);
    expect(bundle.licence_flips.length).toBe(5);
  });

  it('accepts a valid signature with a raw hex key', () => {
    expect(verifySignature(fx.bytes, fx.signature, loadPublicKey(fx.publicKeyHex))).toBe(true);
  });

  it('rejects a tampered bundle', () => {
    const tampered = Buffer.from(fx.bytes.toString('utf8').replace('2025-06-06', '2027-06-06'));
    expect(() => verifyAndParse(tampered, fx.signature, loadPublicKey(fx.publicKeyPem))).toThrow(SignatureError);
  });

  it('verifies before parsing: tampered non-JSON fails on signature, not on JSON', () => {
    expect(() => verifyAndParse(Buffer.from('{not json'), fx.signature, loadPublicKey(fx.publicKeyPem))).toThrow(
      SignatureError,
    );
  });

  it('rejects a signature from a different key', () => {
    const other = generateKeyPairSync('ed25519');
    const sig = sign(null, fx.bytes, other.privateKey).toString('base64');
    expect(verifySignature(fx.bytes, sig, loadPublicKey(fx.publicKeyPem))).toBe(false);
  });

  it('rejects truncated or garbage signatures', () => {
    const key = loadPublicKey(fx.publicKeyPem);
    expect(verifySignature(fx.bytes, fx.signature.slice(0, 40), key)).toBe(false);
    expect(verifySignature(fx.bytes, '!!!!', key)).toBe(false);
    expect(verifySignature(fx.bytes, '', key)).toBe(false);
  });

  it('rejects non-Ed25519 and malformed keys', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() => loadPublicKey(rsa.publicKey.export({ format: 'pem', type: 'spki' }).toString())).toThrow(
      SignatureError,
    );
    expect(() => loadPublicKey('abc123')).toThrow(SignatureError);
    expect(() => loadPublicKey('')).toThrow(SignatureError);
  });

  it('loads and verifies a bundle from disk', async () => {
    const { bundle, source } = await loadVerifiedBundle({
      bundleUrl: '', bundlePath: fx.bundlePath, publicKey: fx.publicKeyPem,
    });
    expect(source).toBe(fx.bundlePath);
    expect(bundle.generated_at).toBe('2025-05-31T06:00:00Z');
  });

  it('downloads bundle and signature over HTTP and verifies them', async () => {
    const requested: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      requested.push(String(url));
      const body = String(url).endsWith('.sig') ? fx.signature : new Uint8Array(fx.bytes);
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    const { bundle } = await loadVerifiedBundle({
      bundleUrl: 'https://api.tripwireci.com/feed/bundle.json', bundlePath: '', publicKey: fx.publicKeyHex, fetchImpl,
    });
    expect(bundle.schema_version).toBe('1.0');
    expect(requested).toEqual([
      'https://api.tripwireci.com/feed/bundle.json',
      'https://api.tripwireci.com/feed/bundle.sig',
    ]);
  });

  it('derives signature URLs', () => {
    expect(signatureUrlFor('https://x.example/data/bundle.json?v=1')).toBe('https://x.example/data/bundle.sig?v=1');
    expect(signatureUrlFor('https://x.example/feed/latest')).toBe('https://x.example/feed/latest.sig');
  });
});
