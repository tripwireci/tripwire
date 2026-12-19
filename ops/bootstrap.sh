#!/usr/bin/env bash
# One-shot local setup: venv, dependencies, dev signing key, seed bundle, builds and every test suite.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> Python venv (.venv) and dependencies"
uv venv --python 3.13 .venv --allow-existing
uv sync

# Use the production signing key from outside the repository when present.
SECRETS_DIR="${TRIPWIRE_SECRETS_DIR:-/home/box/.tripwire-secrets}"
if [[ -z "${TRIPWIRE_SIGNING_KEY:-}" && -f "$SECRETS_DIR/ed25519-private.pem" ]]; then
  TRIPWIRE_SIGNING_KEY="$(cat "$SECRETS_DIR/ed25519-private.pem")"
fi
# Only the publish and verify steps see the production key; tests use their own keys.
SIGN=()
if [[ -n "${TRIPWIRE_SIGNING_KEY:-}" ]]; then
  SIGN=(env "TRIPWIRE_SIGNING_KEY=$TRIPWIRE_SIGNING_KEY")
fi
unset TRIPWIRE_SIGNING_KEY

echo "==> Signing key"
if [[ ! -f keys/signing-key.pem ]]; then
  .venv/bin/python -m pipeline.bundle_signer init-keys
fi

echo "==> Seed bundle from data/state"
"${SIGN[@]}" .venv/bin/python -m pipeline.bundle_signer publish
"${SIGN[@]}" .venv/bin/python -m pipeline.bundle_signer verify

echo "==> Python tests"
.venv/bin/python -m pytest

echo "==> Node dependencies"
npm install --no-audit --no-fund

echo "==> Builds"
npm run build

echo "==> Node tests"
npm test

echo "==> Typecheck"
npm run typecheck

echo "==> Canary smoke run through the built CLI (expects findings, exit code 1)"
set +e
node action/dist/cli.js canary --bundle-path data/bundle.json --public-key data/public-key.pem --today 2025-06-01
code=$?
set -e
if [[ $code -ne 1 ]]; then
  echo "canary smoke run: expected exit code 1, got $code" >&2
  exit 1
fi
echo "==> All good"
