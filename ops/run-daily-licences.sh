#!/usr/bin/env bash
# 03:00 UTC: deterministic licence-flip scan across the watchlist.
source "$(dirname "$0")/lib.sh"

job() {
  log "licence scanner start"
  "$PY" -m pipeline.licence_scanner "$@"
  "$PY" -m pipeline.heartbeat beat --job licences
  "$ROOT/ops/publish-bundle.sh"
  log "licence scanner done"
}

with_lock licences job "$@" >>"$LOG_DIR/licences.log" 2>&1
