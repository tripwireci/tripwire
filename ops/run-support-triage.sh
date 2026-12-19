#!/usr/bin/env bash
# Every 6 hours: pull queued support mail and process it with the refund-first policy.
# Set TRIPWIRE_DRY_RUN=1 to plan Stripe actions and emails without executing them.
source "$(dirname "$0")/lib.sh"

job() {
  log "support triage start"
  "$PY" -m pipeline.support_triage --pull "$@"
  "$PY" -m pipeline.heartbeat beat --job support
  log "support triage done"
}

with_lock support job "$@" >>"$LOG_DIR/support.log" 2>&1
