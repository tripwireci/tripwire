import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from pipeline import support_triage as st
from pipeline.config import BrandConfig

NOW = datetime(2025, 6, 1, 12, 0, tzinfo=UTC)
EM_DASH = chr(0x2014)  # built at runtime so the source itself stays free of the character
CFG = BrandConfig()
DOCS = "## FILE: faq.md\nThe Action runs locally. Public repositories need no key."


class FakeStripe:
    """httpx MockTransport emulating the handful of Stripe endpoints we use."""

    def __init__(self, charge_age_days: float | None = 3, has_customer=True):
        self.calls: list[tuple[str, str, str]] = []
        self.charge_age_days = charge_age_days
        self.has_customer = has_customer

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append((request.method, request.url.path, request.content.decode()))
        path = request.url.path
        if request.method == "GET" and path == "/v1/customers":
            data = [{"id": "cus_1", "email": request.url.params["email"]}] if self.has_customer else []
            return httpx.Response(200, json={"data": data})
        if request.method == "GET" and path == "/v1/charges":
            if self.charge_age_days is None:
                return httpx.Response(200, json={"data": []})
            created = int((NOW - timedelta(days=self.charge_age_days)).timestamp())
            return httpx.Response(200, json={"data": [
                {"id": "ch_1", "paid": True, "status": "succeeded", "refunded": False, "created": created}]})
        if request.method == "GET" and path == "/v1/subscriptions":
            return httpx.Response(200, json={"data": [
                {"id": "sub_1", "status": "active", "current_period_end": int((NOW + timedelta(days=9)).timestamp())},
                {"id": "sub_old", "status": "canceled"}]})
        if request.method == "POST" and path == "/v1/refunds":
            return httpx.Response(200, json={"id": "re_1"})
        if request.method == "DELETE" and path.startswith("/v1/subscriptions/"):
            return httpx.Response(200, json={"id": path.rsplit("/", 1)[-1], "status": "canceled"})
        if request.method == "POST" and path.startswith("/v1/subscriptions/"):
            return httpx.Response(200, json={"id": path.rsplit("/", 1)[-1], "cancel_at_period_end": True})
        return httpx.Response(404, json={"error": path})

    def writes(self):
        return [(m, p, b) for m, p, b in self.calls if m != "GET"]


def make(fake: FakeStripe, dry_run=False):
    client = httpx.Client(base_url="https://api.stripe.com", transport=httpx.MockTransport(fake))
    return st.StripeRefunds("rk_test_123", dry_run=dry_run, client=client), st.Mailer(CFG, dry_run=True)


def msg(subject, body, sender="Dev <dev@customer.example>"):
    return st.Message.from_dict({"id": "t1", "from": sender, "subject": subject, "body": body})


def resolved_responder(prompt):
    return json.dumps({"resolved": True, "answer": "Hello, the Action runs entirely on your runner. Tripwire Support",
                       "citations": ["faq.md"]})


def unresolved_responder(prompt):
    return json.dumps({"resolved": False, "answer": "", "citations": []})


def never(prompt):
    raise AssertionError("responder must not be called for refund requests")


def test_message_parsing_extracts_address():
    assert msg("x", "y").sender == "dev@customer.example"


@pytest.mark.parametrize("text", ["Can I get a refund?", "I want my money back", "please reimburse me",
                                  "Cancel and refund please"])
def test_refund_detection(text):
    assert st.is_refund_request(msg("Billing", text))


def test_refund_within_30_days_refunds_and_cancels():
    fake = FakeStripe(charge_age_days=12)
    stripe, mailer = make(fake)
    res = st.triage(msg("Refund", "Please refund me"), stripe, mailer, never, CFG, DOCS, NOW)
    assert res.action == "refunded" and res.refund_id == "re_1" and res.cancelled == ["sub_1"]
    writes = fake.writes()
    assert ("POST", "/v1/refunds") == writes[0][:2] and "charge=ch_1" in writes[0][2]
    assert ("DELETE", "/v1/subscriptions/sub_1") == writes[1][:2]
    assert len(writes) == 2
    assert mailer.sent[0]["to"] == ["dev@customer.example"]
    assert "full refund" in mailer.sent[0]["text"]


def test_refund_on_day_30_boundary_is_honoured():
    fake = FakeStripe(charge_age_days=30)
    stripe, mailer = make(fake)
    assert st.triage(msg("Refund", "refund"), stripe, mailer, never, CFG, DOCS, NOW).action == "refunded"


def test_refund_outside_window_cancels_at_period_end_without_refund():
    fake = FakeStripe(charge_age_days=45)
    stripe, mailer = make(fake)
    res = st.triage(msg("Refund", "refund please"), stripe, mailer, never, CFG, DOCS, NOW)
    assert res.action == "cancel_at_period_end" and res.refund_id is None
    writes = fake.writes()
    assert [(m, p) for m, p, _ in writes] == [("POST", "/v1/subscriptions/sub_1")]
    assert "cancel_at_period_end=true" in writes[0][2]
    assert "2025-06-10" in mailer.sent[0]["text"]


def test_answered_ticket_has_no_billing_side_effects():
    fake = FakeStripe()
    stripe, mailer = make(fake)
    res = st.triage(msg("Question", "Does my code leave the runner?"), stripe, mailer,
                    resolved_responder, CFG, DOCS, NOW)
    assert res.action == "answered" and res.resolved
    assert fake.writes() == []
    assert mailer.sent[0]["subject"] == "Re: Question"


def test_unresolved_ticket_triggers_refund_first():
    fake = FakeStripe(charge_age_days=90)  # refund-first applies regardless of age
    stripe, mailer = make(fake)
    res = st.triage(msg("Help", "Something odd with SAML SSO"), stripe, mailer,
                    unresolved_responder, CFG, DOCS, NOW)
    assert res.action == "refunded" and not res.resolved
    assert [p for _, p, _ in fake.writes()] == ["/v1/refunds", "/v1/subscriptions/sub_1"]


@pytest.mark.parametrize("output", ["not json at all",
                                    json.dumps({"resolved": True, "answer": "Short", "citations": ["faq.md"]}),
                                    json.dumps({"resolved": True, "answer": "A long enough answer text here.", "citations": []}),
                                    json.dumps({"resolved": True, "citations": ["faq.md"],
                                                "answer": "Our support bot handled this for you, all good now."})])
def test_malformed_or_off_brand_answers_count_as_unresolved(output):
    fake = FakeStripe()
    stripe, mailer = make(fake)
    res = st.triage(msg("Q", "question"), stripe, mailer, lambda p: output, CFG, DOCS, NOW)
    assert res.action == "refunded"


def test_answer_mentioning_model_ids_is_allowed():
    def responder(prompt):
        return json.dumps({"resolved": True, "citations": ["rules.md"],
                           "answer": "claude-3-opus-20240229 and gpt-4-32k are covered by rule TW001."})
    stripe, mailer = make(FakeStripe())
    assert st.triage(msg("Q", "which models?"), stripe, mailer, responder, CFG, DOCS, NOW).action == "answered"


def test_em_dashes_removed_from_outbound_copy():
    def responder(prompt):
        return json.dumps({"resolved": True, "citations": ["faq.md"],
                           "answer": f"Yes {EM_DASH} the Action verifies the bundle signature first."})
    stripe, mailer = make(FakeStripe())
    st.triage(msg("Q", "q"), stripe, mailer, responder, CFG, DOCS, NOW)
    assert EM_DASH not in mailer.sent[0]["text"]


def test_unknown_sender_gets_no_account_reply_and_no_writes():
    fake = FakeStripe(has_customer=False)
    stripe, mailer = make(fake)
    res = st.triage(msg("Refund", "refund"), stripe, mailer, never, CFG, DOCS, NOW)
    assert res.action == "no_account" and fake.writes() == []


def test_dry_run_performs_no_writes():
    fake = FakeStripe(charge_age_days=2)
    stripe, mailer = make(fake, dry_run=True)
    res = st.triage(msg("Refund", "refund"), stripe, mailer, never, CFG, DOCS, NOW)
    assert res.action == "refunded" and res.dry_run
    assert fake.writes() == []
    assert any("/v1/refunds" in p for p in stripe.planned)


def test_process_queue_moves_files(tmp_path):
    inbox = tmp_path / "inbox"
    inbox.mkdir()
    (inbox / "a.json").write_text(json.dumps({"from": "dev@customer.example", "subject": "Q", "body": "hi"}))
    (inbox / "b.json").write_text("{broken")
    stripe, mailer = make(FakeStripe())
    results = st.process_queue(inbox, lambda m: st.triage(m, stripe, mailer, resolved_responder, CFG, DOCS, NOW))
    assert [r.message_id for r in results] == ["a"]
    assert (tmp_path / "processed" / "a.json").exists()
    assert (tmp_path / "failed" / "b.json").exists()
    assert (tmp_path / "triage-log.jsonl").read_text().count("\n") == 1


def test_email_templates_are_brand_clean():
    for path in st.TEMPLATES_DIR.glob("*.txt"):
        text = path.read_text()
        assert EM_DASH not in text
        assert not st._FORBIDDEN_OUTBOUND.search(text), path.name
