#!/usr/bin/env bash
# Sign the bundle, verify it, rebuild the site and (optionally) deploy.
# Deploy steps run only when CLOUDFLARE_API_TOKEN is set.
source "$(dirname "$0")/lib.sh"

publish() {
  "$PY" -m pipeline.bundle_signer publish
  "$PY" -m pipeline.bundle_signer verify
  "$PY" -m pipeline.heartbeat beat --job publish

  if command -v node >/dev/null 2>&1 && [[ -d "$ROOT/node_modules" ]]; then
    npm run build -w site --silent
  fi

  if [[ -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then
    local bucket="${TRIPWIRE_R2_BUCKET:-tripwire-feed}"
    for f in bundle.json bundle.sig deprecations.json licence-flips.json public-key.pem heartbeat.json; do
      [[ -f "$ROOT/data/$f" ]] || continue
      npx --yes wrangler r2 object put "$bucket/$f" --file "$ROOT/data/$f" --remote >/dev/null
    done
    npx --yes wrangler pages deploy "$ROOT/site/public" --project-name "${TRIPWIRE_PAGES_PROJECT:-tripwire}" >/dev/null
    log "deployed feed and site"
  fi
}

# Publishing must not be skipped, so wait (up to 10 minutes) instead of exiting.
exec 8>"$LOCK_DIR/tripwire-publish.lock"
flock -w 600 8 || { log "timed out waiting for publish lock"; exit 1; }
publish
