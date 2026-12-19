#!/usr/bin/env bash
# Shared helpers for the pipeline host jobs.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${TRIPWIRE_LOG_DIR:-$ROOT/.logs}"
LOCK_DIR="${TRIPWIRE_LOCK_DIR:-/tmp}"
mkdir -p "$LOG_DIR"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

# Host secrets live outside the repository. Files are optional.
SECRETS_DIR="${TRIPWIRE_SECRETS_DIR:-/home/box/.tripwire-secrets}"
for f in cloudflare.env admin.env resend.env extractors.env; do
  if [[ -f "$SECRETS_DIR/$f" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$SECRETS_DIR/$f"
    set +a
  fi
done
if [[ -z "${TRIPWIRE_SIGNING_KEY:-}" && -f "$SECRETS_DIR/ed25519-private.pem" ]]; then
  TRIPWIRE_SIGNING_KEY="$(cat "$SECRETS_DIR/ed25519-private.pem")"
  export TRIPWIRE_SIGNING_KEY
fi

PY="$ROOT/.venv/bin/python"
[[ -x "$PY" ]] || PY="$(command -v python3)"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

# with_lock NAME CMD...: run CMD under an exclusive non-blocking flock.
with_lock() {
  local name="$1"; shift
  exec 9>"$LOCK_DIR/tripwire-$name.lock"
  if ! flock -n 9; then
    log "another $name run holds the lock; exiting"
    exit 0
  fi
  "$@"
}

cd "$ROOT"
