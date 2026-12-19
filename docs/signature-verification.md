# Signature verification

The feed is a single file, `bundle.json`, with a detached Ed25519 signature in `bundle.sig` (base64). The signature covers the exact bytes of `bundle.json`, which is written in canonical form: sorted keys, compact separators, UTF-8.

## What the Action does

1. Downloads `bundle.json` and `bundle.sig`, or reads them from `bundle-path`.
2. Verifies the signature with Node's built-in `crypto.verify` against the public key embedded in the Action release, or the `public-key` input.
3. Only after a successful check does it parse the JSON. An invalid signature fails the job with TW900 and nothing is scanned.

Your source code is never uploaded. The only network requests are the bundle download and, for private repositories, the licence key check.

## Public key

The current public key is published at `https://tripwireci.com/data/public-key.pem` and as raw hex at `https://tripwireci.com/data/public-key.hex`. It is also pinned in each Action release.

## Verify it yourself

With OpenSSL 3:

```sh
curl -sO https://tripwireci.com/data/bundle.json
curl -sO https://tripwireci.com/data/bundle.sig
curl -sO https://tripwireci.com/data/public-key.pem
base64 -d bundle.sig > bundle.sig.bin
openssl pkeyutl -verify -pubin -inkey public-key.pem -rawin -in bundle.json -sigfile bundle.sig.bin
```

With Node.js:

```js
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const data = readFileSync('bundle.json');
const sig = Buffer.from(readFileSync('bundle.sig', 'utf8').trim(), 'base64');
const key = createPublicKey(readFileSync('public-key.pem', 'utf8'));
console.log(verify(null, data, key, sig) ? 'valid' : 'INVALID');
```

## Offline and air-gapped use

Mirror `bundle.json` and `bundle.sig` into your environment and point the Action at them with `bundle-path`. Verification works the same way and no network access is needed.

## Bundle format

| Field | Description |
| --- | --- |
| `schema_version` | Currently `1.0`. |
| `generated_at` | UTC timestamp of this bundle. |
| `last_verified` | Per-source UTC timestamp of the last successful check. |
| `deprecations` | Model retirement entries: `provider`, `model_id`, `shutdown_date`, `deprecated_date`, `replacement`, `source_url`, `notes`. |
| `licence_flips` | Licence change entries: `ecosystem`, `package`, `from_version`, `to_version`, `from_licence`, `to_licence`, `detected_date`, `severity`, `source_url`, `notes`. |
