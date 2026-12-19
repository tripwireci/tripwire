# Canary repository

A deliberately outdated sample project used by the end-to-end tests. It references
retired and soon-to-retire model identifiers in Python, TypeScript, YAML and env
files, and pins dependency versions that sit past a licence change in the test
fixture feed (`fixtures/feed.json`).

Package names starting with `tw-canary-` are fictional and exist only for testing.

Run it locally from the repo root:

```sh
node action/dist/cli.js canary --bundle-path fixtures/out/bundle.json --public-key fixtures/out/public-key.pem --today 2025-06-01
```
