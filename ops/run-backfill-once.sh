#!/usr/bin/env bash
# One-off backfill of aws_bedrock, azure_openai and cohere deprecations.
# Removes its own crontab entry first so it never repeats.
source "$(dirname "$0")/lib.sh"

LOG="$ROOT/.logs/backfill-20261218.log"
exec >>"$LOG" 2>&1

# Drop the one-off entry from the crontab.
if command -v crontab >/dev/null 2>&1; then
  crontab -l 2>/dev/null | grep -v 'run-backfill-once.sh' | grep -v '^# One-off backfill' | grep -v '^CRON_TZ=America/El_Salvador$' > /tmp/tripwire-cron.$$ || true
  crontab /tmp/tripwire-cron.$$
  rm -f /tmp/tripwire-cron.$$
fi

log "backfill start"

counts() {
  "$PY" - <<'PY'
import json
s = json.load(open("data/state/verified_deprecations.json"))
seeds = set()
for p, v in s.get("providers", {}).items():
    real = [e for e in v.get("entries", []) if not (e.get("notes") or "").startswith("Seed entry pending verification")]
    if not (v.get("seed") or (v.get("entries") and not real)):
        print(p, len(real))
PY
}

before="$(counts)"
log "verified before: $(echo $before | tr '\n' ' ')"

set +e
"$PY" -m pipeline.deprecation_watcher --provider aws_bedrock --provider azure_openai --provider cohere
watch=$?
set -e
log "watcher exit $watch"

after="$(counts)"
log "verified after: $(echo $after | tr '\n' ' ')"

"$ROOT/ops/publish-bundle.sh" || log "publish failed"

if [[ "$before" != "$after" ]]; then
  log "verified records changed; committing data"
  git add data/
  if ! git diff --cached --quiet; then
    git -c user.name="Tripwire Maintainers" -c user.email="maintainers@tripwireci.com" commit -q -m "Refresh provider deprecation data"
    if [[ -f /home/box/.tripwire-secrets/github.env ]]; then
      (
        set -a
        # shellcheck disable=SC1091
        source /home/box/.tripwire-secrets/github.env
        set +a
        b64="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
        git -c http.extraheader="AUTHORIZATION: basic $b64" push origin main && log "pushed main" || log "push failed"
      )
    fi
  fi
else
  log "no change in verified records; nothing committed"
fi

if [[ -x "$ROOT/ops/submit-indexnow.sh" ]]; then
  log "indexnow status $(bash "$ROOT/ops/submit-indexnow.sh" || true)"
fi
log "backfill done"
