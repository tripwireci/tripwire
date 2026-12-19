#!/usr/bin/env bash
# 06:00 UTC: check official deprecation pages, publish agreed entries.
source "$(dirname "$0")/lib.sh"

job() {
  log "deprecation watcher start"
  "$PY" -m pipeline.deprecation_watcher "$@" || {
    log "degraded run, publishing retained data"
    "$ROOT/ops/publish-bundle.sh"
    return 1
  }
  "$PY" -m pipeline.heartbeat beat --job deprecations
  "$ROOT/ops/publish-bundle.sh"
  log "deprecation watcher done"
}

with_lock deprecations job "$@" >>"$LOG_DIR/deprecations.log" 2>&1
