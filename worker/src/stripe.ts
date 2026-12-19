const encoder = new TextEncoder();

export const DEFAULT_TOLERANCE_SECONDS = 300;

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function parseSignatureHeader(header: string): { t: number; v1: string[] } {
  let t = Number.NaN;
  const v1: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=', 2);
    if (k === 't') t = Number(v);
    else if (k === 'v1' && v) v1.push(v);
  }
  return { t, v1 };
}

/**
 * Verify a Stripe-Signature header: HMAC-SHA256 over "<t>.<raw body>" with
 * the endpoint secret, constant-time compared, with replay protection.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSeconds: number,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
): Promise<void> {
  if (!secret) throw new WebhookSignatureError('webhook secret not configured');
  if (!header) throw new WebhookSignatureError('missing Stripe-Signature header');
  const { t, v1 } = parseSignatureHeader(header);
  if (!Number.isFinite(t) || !v1.length) throw new WebhookSignatureError('malformed Stripe-Signature header');
  if (Math.abs(nowSeconds - t) > toleranceSeconds) throw new WebhookSignatureError('timestamp outside tolerance');
  const expected = await hmacSha256Hex(secret, `${t}.${rawBody}`);
  if (!v1.some((sig) => timingSafeEqualHex(sig, expected))) {
    throw new WebhookSignatureError('signature mismatch');
  }
}

/** Build a header the way Stripe does. Used by tests and local tooling. */
export async function signStripePayload(rawBody: string, secret: string, t: number): Promise<string> {
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${rawBody}`)}`;
}
