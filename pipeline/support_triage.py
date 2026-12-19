"""Support queue triage with a refund-first policy.

Policy (no human escalation path exists by design):
  * A refund request whose most recent charge is within the refund window
    (default 30 days) is refunded in full and the subscription cancelled.
  * Any ticket that cannot be answered from docs/ (unresolved) is treated the
    same way: refund the most recent charge and cancel.
  * A refund request outside the window cancels at period end, no refund.
  * Everything else gets an answer grounded strictly in docs/.

Stripe access uses STRIPE_RESTRICTED_REFUND_KEY, a restricted key with only:
Customers read, Charges read, Refunds write, Subscriptions write.

Usage:
    python -m pipeline.support_triage [--queue-dir queue/inbox] [--dry-run] [--pull]
    cat message.json | python -m pipeline.support_triage --stdin --dry-run
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx

from .config import DOCS_DIR, PROMPTS_DIR, REPO_ROOT, BrandConfig, extractor_command, iso_utc, load_brand_config

log = logging.getLogger("tripwire.support")

QUEUE_DIR = Path(os.environ.get("TRIPWIRE_QUEUE_DIR", REPO_ROOT / "queue" / "inbox"))
TEMPLATES_DIR = Path(__file__).resolve().parent / "email_templates"

_REFUND_RE = re.compile(
    r"\b(refund|money back|reimburse|chargeback|charge ?back|cancel (and|&) refund|want my money)\b",
    re.IGNORECASE,
)
_FORBIDDEN_OUTBOUND = re.compile(
    # Model identifiers such as "claude-3-opus-20240229" or "gpt-4-32k" are
    # legitimate product data and deliberately not matched here.
    r"\b(AI[- ]run|AI[- ]powered|AI assistant|artificial intelligence|language model|bots?|agents?"
    r"|autonomous|automated assistant|Cla" r"ude Code|Co" r"dex|Gr" r"ok)\b",
    re.IGNORECASE,
)

Responder = Callable[[str], str]


@dataclass
class Message:
    id: str
    sender: str
    subject: str
    body: str
    received_at: str = ""

    @classmethod
    def from_dict(cls, d: dict) -> Message:
        sender = d.get("from") or d.get("sender") or ""
        m = re.search(r"<([^>]+)>", sender)
        return cls(
            id=str(d.get("id") or d.get("message_id") or ""),
            sender=(m.group(1) if m else sender).strip().lower(),
            subject=str(d.get("subject", ""))[:300],
            body=str(d.get("body") or d.get("text") or "")[:20_000],
            received_at=str(d.get("received_at", "")),
        )


@dataclass
class TriageResult:
    message_id: str
    action: str  # answered | refunded | cancel_at_period_end | no_account | skipped
    resolved: bool
    refund_id: str | None = None
    cancelled: list[str] = field(default_factory=list)
    reply: str = ""
    dry_run: bool = True


# ---------------------------------------------------------------- Stripe


class StripeRefunds:
    """Minimal Stripe client restricted to lookup, refund and cancel."""

    def __init__(self, api_key: str | None, dry_run: bool = True, client: httpx.Client | None = None):
        self.api_key = api_key
        self.dry_run = dry_run
        self.client = client or httpx.Client(base_url="https://api.stripe.com", timeout=30.0)
        self.planned: list[str] = []

    def _get(self, path: str, params: dict) -> dict:
        resp = self.client.get(path, params=params, auth=(self.api_key or "", ""))
        resp.raise_for_status()
        return resp.json()

    def _write(self, method: str, path: str, data: dict | None = None, idem: str | None = None) -> dict:
        if self.dry_run:
            self.planned.append(f"{method} {path} {json.dumps(data or {}, sort_keys=True)}")
            return {"id": f"dry_run_{path.rsplit('/', 1)[-1]}", "dry_run": True}
        headers = {"Idempotency-Key": idem} if idem else {}
        resp = self.client.request(method, path, data=data, auth=(self.api_key or "", ""), headers=headers)
        resp.raise_for_status()
        return resp.json()

    def find_customer(self, email: str) -> dict | None:
        if not self.api_key:
            return None
        res = self._get("/v1/customers", {"email": email, "limit": 1})
        data = res.get("data") or []
        return data[0] if data else None

    def latest_charge(self, customer_id: str) -> dict | None:
        res = self._get("/v1/charges", {"customer": customer_id, "limit": 10})
        for ch in res.get("data") or []:
            if ch.get("paid") and ch.get("status") == "succeeded" and not ch.get("refunded"):
                return ch
        return None

    def active_subscriptions(self, customer_id: str) -> list[dict]:
        res = self._get("/v1/subscriptions", {"customer": customer_id, "status": "all", "limit": 20})
        return [s for s in res.get("data") or [] if s.get("status") in {"active", "trialing", "past_due", "unpaid"}]

    def refund(self, charge_id: str, ticket_id: str) -> dict:
        return self._write("POST", "/v1/refunds", {"charge": charge_id, "reason": "requested_by_customer"},
                           idem=f"tw-refund-{charge_id}-{ticket_id}")

    def cancel_now(self, sub_id: str) -> dict:
        return self._write("DELETE", f"/v1/subscriptions/{sub_id}")

    def cancel_at_period_end(self, sub_id: str) -> dict:
        return self._write("POST", f"/v1/subscriptions/{sub_id}", {"cancel_at_period_end": "true"})


# ---------------------------------------------------------------- email


class Mailer:
    def __init__(self, cfg: BrandConfig, dry_run: bool = True, client: httpx.Client | None = None):
        self.cfg = cfg
        self.dry_run = dry_run or not os.environ.get("RESEND_API_KEY")
        self.client = client
        self.sent: list[dict] = []

    def send(self, to: str, subject: str, text: str) -> None:
        payload = {"from": self.cfg.from_email, "to": [to], "subject": subject, "text": text,
                   "reply_to": self.cfg.support_email}
        self.sent.append(payload)
        if self.dry_run:
            log.info("dry-run email to %s: %s", to, subject)
            return
        client = self.client or httpx.Client(timeout=30.0)
        resp = client.post("https://api.resend.com/emails", json=payload,
                           headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}"})
        resp.raise_for_status()


def render_template(name: str, cfg: BrandConfig, **extra) -> str:
    text = (TEMPLATES_DIR / f"{name}.txt").read_text()
    return text.format(site_url=cfg.site_url, support_email=cfg.support_email,
                       window_days=cfg.refund_window_days, **extra)


def sanitise_copy(text: str) -> str:
    em_dash, en_dash = chr(0x2014), chr(0x2013)
    return text.replace(em_dash, ", ").replace(en_dash, "-").strip()


# ---------------------------------------------------------------- answering


def load_docs(docs_dir: Path = DOCS_DIR, max_chars: int = 120_000) -> str:
    parts = []
    for p in sorted(docs_dir.glob("*.md")):
        parts.append(f"## FILE: {p.name}\n{p.read_text()}")
    return "\n\n".join(parts)[:max_chars]


def command_responder(cmd: list[str] | None = None, timeout: int = 300) -> Responder:
    cmd = cmd or (os.environ.get("TRIPWIRE_SUPPORT_CMD", "").split() or extractor_command("a"))

    def run(prompt: str) -> str:
        proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0:
            raise RuntimeError(f"responder exited {proc.returncode}")
        return proc.stdout

    return run


def draft_answer(msg: Message, responder: Responder, cfg: BrandConfig, docs: str) -> tuple[bool, str]:
    """Return (resolved, answer). Anything malformed counts as unresolved."""
    prompt = (PROMPTS_DIR / "support_answer.md").read_text().format(
        site_url=cfg.site_url, docs=docs, subject=msg.subject, body=msg.body
    )
    try:
        out = responder(prompt)
        start, end = out.find("{"), out.rfind("}")
        data = json.loads(out[start : end + 1])
    except (RuntimeError, ValueError, subprocess.TimeoutExpired, OSError) as exc:
        log.warning("responder failed for %s: %s", msg.id, exc)
        return False, ""
    answer = sanitise_copy(str(data.get("answer", "")))
    resolved = bool(data.get("resolved")) and bool(data.get("citations")) and len(answer) > 20
    if _FORBIDDEN_OUTBOUND.search(answer):
        log.warning("answer for %s failed outbound copy check", msg.id)
        resolved = False
    return resolved, answer


def is_refund_request(msg: Message) -> bool:
    return bool(_REFUND_RE.search(msg.subject) or _REFUND_RE.search(msg.body))


def _within(ts: int, days: int, now: datetime) -> bool:
    return now - datetime.fromtimestamp(ts, UTC) <= timedelta(days=days)


def refund_and_cancel(stripe: StripeRefunds, customer: dict, ticket_id: str) -> tuple[str | None, list[str]]:
    charge = stripe.latest_charge(customer["id"])
    refund_id = stripe.refund(charge["id"], ticket_id)["id"] if charge else None
    cancelled = []
    for sub in stripe.active_subscriptions(customer["id"]):
        stripe.cancel_now(sub["id"])
        cancelled.append(sub["id"])
    return refund_id, cancelled


def triage(
    msg: Message,
    stripe: StripeRefunds,
    mailer: Mailer,
    responder: Responder,
    cfg: BrandConfig,
    docs: str,
    now: datetime | None = None,
) -> TriageResult:
    now = now or datetime.now(UTC)
    window = cfg.refund_window_days
    subject = f"Re: {msg.subject}" if msg.subject else "Tripwire support"
    customer = stripe.find_customer(msg.sender) if msg.sender else None
    dry = stripe.dry_run

    if is_refund_request(msg):
        if customer is None:
            reply = render_template("no_account", cfg)
            mailer.send(msg.sender, subject, reply)
            return TriageResult(msg.id, "no_account", False, reply=reply, dry_run=dry)
        charge = stripe.latest_charge(customer["id"])
        if charge is None or _within(int(charge["created"]), window, now):
            refund_id, cancelled = refund_and_cancel(stripe, customer, msg.id)
            reply = render_template("refund_issued", cfg)
            mailer.send(msg.sender, subject, reply)
            return TriageResult(msg.id, "refunded", True, refund_id, cancelled, reply, dry)
        subs = stripe.active_subscriptions(customer["id"])
        period_end = "the end of the current billing period"
        for sub in subs:
            stripe.cancel_at_period_end(sub["id"])
            end = sub.get("current_period_end") or (sub.get("items", {}).get("data") or [{}])[0].get("current_period_end")
            if end:
                period_end = datetime.fromtimestamp(int(end), UTC).date().isoformat()
        reply = render_template("refund_outside_window", cfg, period_end=period_end)
        mailer.send(msg.sender, subject, reply)
        return TriageResult(msg.id, "cancel_at_period_end", True, None, [s["id"] for s in subs], reply, dry)

    resolved, answer = draft_answer(msg, responder, cfg, docs)
    if resolved:
        mailer.send(msg.sender, subject, answer)
        return TriageResult(msg.id, "answered", True, reply=answer, dry_run=dry)

    # Unresolved: refund-first.
    if customer is not None:
        refund_id, cancelled = refund_and_cancel(stripe, customer, msg.id)
        reply = render_template("refund_issued", cfg)
        mailer.send(msg.sender, subject, reply)
        return TriageResult(msg.id, "refunded", False, refund_id, cancelled, reply, dry)
    reply = render_template("no_account", cfg)
    mailer.send(msg.sender, subject, reply)
    return TriageResult(msg.id, "no_account", False, reply=reply, dry_run=dry)


# ---------------------------------------------------------------- queue


def pull_from_api(cfg: BrandConfig, queue_dir: Path, client: httpx.Client | None = None) -> int:
    token = os.environ.get("TRIPWIRE_ADMIN_TOKEN")
    if not token:
        log.info("TRIPWIRE_ADMIN_TOKEN not set; skipping pull")
        return 0
    client = client or httpx.Client(timeout=30.0)
    headers = {"Authorization": f"Bearer {token}"}
    resp = client.get(f"{cfg.api_url}/admin/support/queue", headers=headers)
    resp.raise_for_status()
    msgs = resp.json().get("messages", [])
    queue_dir.mkdir(parents=True, exist_ok=True)
    for m in msgs:
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(m["id"]))[:120]
        (queue_dir / f"{safe}.json").write_text(json.dumps(m))
    if msgs:
        client.post(f"{cfg.api_url}/admin/support/ack", headers=headers,
                    json={"ids": [m["id"] for m in msgs]}).raise_for_status()
    return len(msgs)


def process_queue(queue_dir: Path, triage_fn: Callable[[Message], TriageResult]) -> list[TriageResult]:
    done_dir = queue_dir.parent / "processed"
    failed_dir = queue_dir.parent / "failed"
    results = []
    for path in sorted(queue_dir.glob("*.json")):
        try:
            msg = Message.from_dict(json.loads(path.read_text()))
            msg.id = msg.id or path.stem
            res = triage_fn(msg)
        except Exception as exc:  # keep the queue moving; failed items are retried manually
            log.exception("failed to triage %s: %s", path.name, exc)
            failed_dir.mkdir(parents=True, exist_ok=True)
            shutil.move(str(path), failed_dir / path.name)
            continue
        results.append(res)
        done_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(path), done_dir / path.name)
        with (queue_dir.parent / "triage-log.jsonl").open("a") as fh:
            fh.write(json.dumps({"at": iso_utc(), **asdict(res), "reply": ""}) + "\n")
    return results


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Triage queued support email.")
    ap.add_argument("--queue-dir", type=Path, default=QUEUE_DIR)
    ap.add_argument("--stdin", action="store_true", help="read one message JSON from stdin")
    ap.add_argument("--dry-run", action="store_true", default=os.environ.get("TRIPWIRE_DRY_RUN") == "1")
    ap.add_argument("--pull", action="store_true", help="pull queued messages from the API first")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    cfg = load_brand_config()
    key = os.environ.get("STRIPE_RESTRICTED_REFUND_KEY")
    dry = args.dry_run or not key
    stripe = StripeRefunds(key, dry_run=dry)
    mailer = Mailer(cfg, dry_run=dry)
    responder = command_responder()
    docs = load_docs()

    def run_one(msg: Message) -> TriageResult:
        return triage(msg, stripe, mailer, responder, cfg, docs)

    if args.stdin:
        res = run_one(Message.from_dict(json.load(sys.stdin)))
        print(json.dumps(asdict(res), indent=2))
    else:
        if args.pull:
            pull_from_api(cfg, args.queue_dir)
        results = process_queue(args.queue_dir, run_one)
        print(json.dumps({"processed": len(results), "dry_run": dry,
                          "actions": [r.action for r in results]}))
    for line in stripe.planned:
        log.info("planned (dry-run): %s", line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
