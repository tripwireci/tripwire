import json

import httpx
import pytest

from pipeline import deprecation_watcher as dw
from pipeline.schema import DeprecationEntry

URL = "https://platform.openai.com/docs/deprecations"
PAGE = """<html><head><style>.x{}</style><script>var a=1</script></head><body>
<h1>Deprecations</h1><table><tr><th>Model</th><th>Shutdown</th><th>Replacement</th></tr>
<tr><td>gpt-4-32k</td><td>2025-06-06</td><td>gpt-4o</td></tr>
<tr><td>text-davinci-003</td><td>2024-01-04</td><td>gpt-3.5-turbo-instruct</td></tr></table></body></html>"""

ENTRIES = [
    {"provider": "openai", "model_id": "gpt-4-32k", "shutdown_date": "2025-06-06",
     "deprecated_date": "2024-06-06", "replacement": "gpt-4o", "source_url": URL, "notes": None},
    {"provider": "openai", "model_id": "text-davinci-003", "shutdown_date": "2024-01-04",
     "deprecated_date": None, "replacement": "gpt-3.5-turbo-instruct", "source_url": URL, "notes": None},
]


def answer(entries, fenced=False, chatter=True):
    body = json.dumps({"provider": "openai", "entries": entries})
    if fenced:
        body = f"```json\n{body}\n```"
    return (f"Here is the result:\n{body}\nDone." if chatter else body)


def static(output):
    return lambda prompt: output


def entries(raw):
    return [DeprecationEntry.model_validate(e) for e in raw]


# ------------------------------------------------------------- parsing


def test_html_to_text_strips_scripts_and_keeps_cells():
    text = dw.html_to_text(PAGE)
    assert "var a" not in text and ".x{}" not in text
    assert "gpt-4-32k" in text and "2025-06-06" in text


def test_content_hash_is_order_independent_and_sensitive():
    a = dw.content_hash([("u1", "x"), ("u2", "y")])
    assert a == dw.content_hash([("u2", "y"), ("u1", "x")])
    assert a != dw.content_hash([("u1", "x"), ("u2", "z")])


@pytest.mark.parametrize("fenced,chatter", [(False, False), (True, True), (False, True)])
def test_parse_extraction_variants(fenced, chatter):
    out = dw.parse_extraction("openai", answer(ENTRIES, fenced, chatter), [URL])
    assert [e.model_id for e in out] == ["gpt-4-32k", "text-davinci-003"]


def test_parse_extraction_rejects_garbage_and_bad_entries():
    with pytest.raises(dw.ExtractionError):
        dw.parse_extraction("openai", "I could not find anything.", [URL])
    bad = [{**ENTRIES[0], "shutdown_date": "June 2025"}]
    with pytest.raises(dw.ExtractionError):
        dw.parse_extraction("openai", answer(bad), [URL])
    with pytest.raises(dw.ExtractionError):
        dw.parse_extraction("openai", json.dumps({"provider": "google", "entries": []}), [URL])


def test_parse_extraction_pins_source_url_to_provider_host():
    e = dict(ENTRIES[0], source_url="https://evil.example/fake")
    out = dw.parse_extraction("openai", answer([e]), [URL])
    assert str(out[0].source_url) == URL


def test_prompt_contains_schema_and_document():
    prompt = dw.build_prompt("openai", [(URL, "gpt-4-32k 2025-06-06 {braces}")])
    assert '"shutdown_date": "YYYY-MM-DD"' in prompt
    assert "{braces}" in prompt and URL in prompt


# ------------------------------------------------------------- agreement


def test_agreement_identical_sets_in_any_order():
    res = dw.AgreementValidator.compare(entries(ENTRIES), entries(list(reversed(ENTRIES))))
    assert res.agreed and len(res.entries) == 2


def test_agreement_canonicalises_case_and_quotes_and_ignores_notes():
    b = [dict(e, notes="extra prose", model_id=e["model_id"].upper()) for e in ENTRIES]
    res = dw.AgreementValidator.compare(entries(ENTRIES), entries(b))
    assert res.agreed
    assert all(e.notes is None for e in res.entries)


def test_agreement_drops_deprecated_date_when_extractors_differ():
    b = [dict(ENTRIES[0], deprecated_date="2024-06-07"), ENTRIES[1]]
    res = dw.AgreementValidator.compare(entries(ENTRIES), entries(b))
    assert res.agreed
    assert next(e for e in res.entries if e.model_id == "gpt-4-32k").deprecated_date is None


@pytest.mark.parametrize(
    "mutate,field",
    [
        (lambda b: [dict(b[0], shutdown_date="2025-06-07"), b[1]], "mismatched"),
        (lambda b: [dict(b[0], replacement="gpt-4.1"), b[1]], "mismatched"),
        (lambda b: [b[0]], "only_a"),
        (lambda b: b + [dict(b[0], model_id="gpt-4-32k-0613")], "only_b"),
    ],
)
def test_disagreement_detected(mutate, field):
    res = dw.AgreementValidator.compare(entries(ENTRIES), entries(mutate(ENTRIES)))
    assert not res.agreed
    assert getattr(res, field)
    assert res.entries == []


# ------------------------------------------------------------- process / run


def _state_with_previous():
    prev = dict(ENTRIES[1], notes="previous verified")
    return {"providers": {"openai": {"entries": [prev], "last_verified": "2025-01-01T00:00:00Z"}}}


def test_agreement_publishes_and_updates_hash(tmp_path):
    state, hashes = _state_with_previous(), {}
    out = dw.process_provider("openai", [(URL, "page")], state, hashes,
                              static(answer(ENTRIES)), static(answer(ENTRIES, fenced=True)),
                              disagreements_dir=tmp_path)
    assert out.status == "published"
    ids = [e["model_id"] for e in state["providers"]["openai"]["entries"]]
    assert ids == ["gpt-4-32k", "text-davinci-003"]
    assert hashes["openai"] == dw.content_hash([(URL, "page")])


def test_disagreement_preserves_previous_entries(tmp_path):
    state, hashes = _state_with_previous(), {}
    b = [dict(ENTRIES[0], shutdown_date="2025-07-01"), ENTRIES[1]]
    out = dw.process_provider("openai", [(URL, "page")], state, hashes,
                              static(answer(ENTRIES)), static(answer(b)), disagreements_dir=tmp_path)
    assert out.status == "disagreement"
    prov = state["providers"]["openai"]
    assert prov["entries"] == [dict(ENTRIES[1], notes="previous verified")]
    assert prov["last_verified"] == "2025-01-01T00:00:00Z"
    assert prov["last_attempted"] and prov["outcome"] == "disagreement"
    assert "openai" not in hashes  # retried on the next run
    logs = list(tmp_path.glob("*-openai.json"))
    assert logs and "mismatched" in json.loads(logs[0].read_text())


def test_extractor_crash_is_handled(tmp_path):
    def boom(prompt):
        raise dw.ExtractionError("exit 1")

    state = _state_with_previous()
    out = dw.process_provider("openai", [(URL, "page")], state, {}, boom, static(answer(ENTRIES)),
                              disagreements_dir=tmp_path)
    assert out.status == "error"
    assert state["providers"]["openai"]["last_verified"] == "2025-01-01T00:00:00Z"
    assert len(state["providers"]["openai"]["entries"]) == 1


def test_unchanged_page_skips_extraction(tmp_path):
    pages = [(URL, "page")]
    hashes = {"openai": dw.content_hash(pages)}

    def never(prompt):
        raise AssertionError("extractor must not run")

    state = _state_with_previous()
    out = dw.process_provider("openai", pages, state, hashes, never, never, disagreements_dir=tmp_path)
    assert out.status == "unchanged"
    assert state["providers"]["openai"]["last_verified"] != "2025-01-01T00:00:00Z"


def test_seed_entries_are_replaced_not_merged(tmp_path):
    state = {"providers": {"openai": {"seed": True, "entries": [dict(ENTRIES[0], model_id="old-seed")]}}}
    dw.process_provider("openai", [(URL, "p")], state, {}, static(answer(ENTRIES)),
                        static(answer(ENTRIES)), disagreements_dir=tmp_path)
    prov = state["providers"]["openai"]
    assert "seed" not in prov
    assert "old-seed" not in [e["model_id"] for e in prov["entries"]]


def test_run_end_to_end_with_mock_http(tmp_path):
    def handler(request: httpx.Request):
        return httpx.Response(200, text=PAGE, headers={"content-type": "text/html"})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    kwargs = dict(
        hashes_path=tmp_path / "hashes.json",
        verified_path=tmp_path / "verified.json",
        disagreements_dir=tmp_path / "dis",
        sources={"openai": [URL]},
    )
    calls = []

    def ext(prompt):
        calls.append(prompt)
        return answer(ENTRIES)

    first = dw.run(["openai"], client, ext, ext, **kwargs)
    assert first[0].status == "published" and len(calls) == 2
    second = dw.run(["openai"], client, ext, ext, **kwargs)
    assert second[0].status == "unchanged" and len(calls) == 2
    forced = dw.run(["openai"], client, ext, ext, force=True, **kwargs)
    assert forced[0].status == "published" and len(calls) == 4
    saved = json.loads((tmp_path / "verified.json").read_text())
    assert len(saved["providers"]["openai"]["entries"]) == 2


def test_fetch_failure_does_not_crash(tmp_path):
    client = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    out = dw.run(["openai"], client, static(""), static(""), hashes_path=tmp_path / "h.json",
                 verified_path=tmp_path / "v.json", disagreements_dir=tmp_path,
                 sources={"openai": [URL]})
    assert out[0].status == "error"


@pytest.mark.parametrize("status", ["error", "disagreement"])
def test_degraded_exit(monkeypatch, tmp_path, status):
    monkeypatch.setattr(dw, "STATE_DIR", tmp_path)
    monkeypatch.setattr(dw, "run", lambda *args, **kwargs: [dw.ProviderOutcome("openai", status)])
    assert dw.main([]) == 1
