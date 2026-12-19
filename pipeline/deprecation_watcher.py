"""Daily watcher for official model deprecation pages.

Flow per provider:
  1. Fetch the configured documentation pages and hash their visible text.
  2. If the hash matches data/state/page_hashes.json (and --force is not set),
     mark the provider as verified and move on.
  3. Otherwise run two independent extractors over the same prompt, validate
     both outputs with Pydantic, and compare them with AgreementValidator.
  4. Publish the provider's entries only when both extractors agree. On any
     disagreement or failure keep the previous verified entries and log a diff.

Usage:
    python -m pipeline.deprecation_watcher [--force] [--provider openai ...]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import re
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse

import httpx
from pydantic import ValidationError

from .config import PROMPTS_DIR, STATE_DIR, extractor_command, iso_utc, load_brand_config, read_json, utc_now, write_json
from .schema import PROVIDERS, DeprecationEntry, deprecation_sort_key

log = logging.getLogger("tripwire.deprecations")

SOURCES: dict[str, list[str]] = {
    "openai": ["https://platform.openai.com/docs/deprecations"],
    "anthropic": ["https://docs.claude.com/en/docs/about-claude/model-deprecations"],
    "google": [
        "https://ai.google.dev/gemini-api/docs/deprecations",
        "https://cloud.google.com/vertex-ai/generative-ai/docs/learn/model-versions",
    ],
    "aws_bedrock": [
        "https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle.html",
        "https://docs.aws.amazon.com/bedrock/latest/userguide/model-lifecycle-legacy.html",
    ],
    "azure_openai": [
        "https://learn.microsoft.com/en-us/azure/ai-foundry/openai/concepts/model-retirements"
    ],
    "mistral": ["https://docs.mistral.ai/getting-started/models/models_overview/"],
    "cohere": ["https://docs.cohere.com/docs/deprecations"],
}

HASHES_PATH = STATE_DIR / "page_hashes.json"
VERIFIED_PATH = STATE_DIR / "verified_deprecations.json"
DISAGREEMENTS_DIR = STATE_DIR / "disagreements"
MAX_DOCUMENT_CHARS = 150_000

Extractor = Callable[[str], str]


class ExtractionError(Exception):
    pass


# ---------------------------------------------------------------- fetching


class _TextExtractor(HTMLParser):
    _SKIP = {"script", "style", "noscript", "svg", "head"}
    _BLOCK = {"p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "br", "table", "section"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in self._SKIP:
            self._skip_depth += 1
        elif tag in self._BLOCK:
            self.parts.append("\n")
        elif tag in {"td", "th"}:
            self.parts.append(" | ")

    def handle_endtag(self, tag):
        if tag in self._SKIP and self._skip_depth:
            self._skip_depth -= 1

    def handle_data(self, data):
        if not self._skip_depth:
            self.parts.append(data)


def html_to_text(html: str) -> str:
    parser = _TextExtractor()
    parser.feed(html)
    text = "".join(parser.parts)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n+", "\n", text)
    return text.strip()


def content_hash(pages: list[tuple[str, str]]) -> str:
    h = hashlib.sha256()
    for url, text in sorted(pages):
        h.update(url.encode())
        h.update(b"\0")
        h.update(text.encode())
        h.update(b"\0")
    return h.hexdigest()


def fetch_pages(client: httpx.Client, urls: list[str]) -> list[tuple[str, str]]:
    pages = []
    for url in urls:
        resp = client.get(url)
        resp.raise_for_status()
        ctype = resp.headers.get("content-type", "")
        text = html_to_text(resp.text) if "html" in ctype or "<html" in resp.text[:500].lower() else resp.text
        pages.append((url, text))
    return pages


# ---------------------------------------------------------------- extraction


def build_prompt(provider: str, pages: list[tuple[str, str]]) -> str:
    template = (PROMPTS_DIR / "extract_deprecations.md").read_text()
    doc = "\n\n".join(f"### Source: {url}\n{text}" for url, text in pages)
    return template.format(
        provider=provider,
        urls="\n".join(f"- {u}" for u, _ in pages),
        document=doc[:MAX_DOCUMENT_CHARS],
    )


def command_extractor(cmd: list[str], timeout: int = 900) -> Extractor:
    def run(prompt: str) -> str:
        if not cmd:
            raise ExtractionError("extractor command is not configured")
        proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=timeout)
        if proc.returncode != 0:
            raise ExtractionError(f"{cmd[0]} exited {proc.returncode}: {proc.stderr[-500:]}")
        return proc.stdout

    return run


def _json_candidates(text: str):
    for m in re.finditer(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL):
        yield m.group(1)
    # Last balanced top-level object in the output.
    depth, start, last = 0, None, None
    in_str = esc = False
    for i, ch in enumerate(text):
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"' and depth:
            in_str = True
        elif ch == "{":
            if depth == 0:
                start = i
            depth += 1
        elif ch == "}" and depth:
            depth -= 1
            if depth == 0 and start is not None:
                last = text[start : i + 1]
    if last:
        yield last


def parse_extraction(provider: str, output: str, allowed_urls: list[str]) -> list[DeprecationEntry]:
    data = None
    for cand in _json_candidates(output):
        try:
            data = json.loads(cand)
            if isinstance(data, dict) and "entries" in data:
                break
        except json.JSONDecodeError:
            continue
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        raise ExtractionError("no JSON object with an 'entries' list in extractor output")
    if data.get("provider", provider) != provider:
        raise ExtractionError(f"extractor returned provider {data.get('provider')!r}")
    hosts = {urlparse(u).netloc for u in allowed_urls}
    entries = []
    for raw in data["entries"]:
        if not isinstance(raw, dict):
            raise ExtractionError("entry is not an object")
        raw = {**raw, "provider": provider}
        if not raw.get("source_url") or urlparse(str(raw["source_url"])).netloc not in hosts:
            raw["source_url"] = allowed_urls[0]
        try:
            entries.append(DeprecationEntry.model_validate(raw))
        except ValidationError as exc:
            raise ExtractionError(f"invalid entry {raw.get('model_id')!r}: {exc}") from exc
    return entries


# ---------------------------------------------------------------- agreement


@dataclass
class AgreementResult:
    agreed: bool
    entries: list[DeprecationEntry]
    only_a: list[str] = field(default_factory=list)
    only_b: list[str] = field(default_factory=list)
    mismatched: list[dict] = field(default_factory=list)

    def diff(self) -> dict:
        return {"only_a": self.only_a, "only_b": self.only_b, "mismatched": self.mismatched}


class AgreementValidator:
    """Canonicalises two extracted sets and requires them to be identical.

    Compared fields: model_id, shutdown_date, replacement. Free-text fields
    (notes, source_url) and deprecated_date are not part of the agreement key
    because pages often state them ambiguously; deprecated_date is kept only
    when both extractors report the same value.
    """

    @staticmethod
    def canonical_id(model_id: str) -> str:
        return model_id.strip().strip("`'\"").lower()

    @classmethod
    def canonical(cls, e: DeprecationEntry) -> tuple[str, str, str | None]:
        rep = cls.canonical_id(e.replacement) if e.replacement else None
        return (cls.canonical_id(e.model_id), e.shutdown_date, rep)

    @classmethod
    def compare(cls, a: list[DeprecationEntry], b: list[DeprecationEntry]) -> AgreementResult:
        def index(entries):
            out: dict[str, DeprecationEntry] = {}
            dupes: set[str] = set()
            for e in entries:
                k = cls.canonical_id(e.model_id)
                if k in out and cls.canonical(out[k]) != cls.canonical(e):
                    dupes.add(k)
                out[k] = e
            return out, dupes

        ia, da = index(a)
        ib, db = index(b)
        only_a = sorted(set(ia) - set(ib))
        only_b = sorted(set(ib) - set(ia))
        mismatched = []
        for k in sorted(set(ia) & set(ib)):
            ca, cb = cls.canonical(ia[k]), cls.canonical(ib[k])
            if ca != cb:
                mismatched.append({"model_id": k, "a": list(ca), "b": list(cb)})
        for k in sorted(da | db):
            mismatched.append({"model_id": k, "reason": "conflicting duplicate rows"})
        agreed = not (only_a or only_b or mismatched)
        merged = []
        if agreed:
            for k in sorted(ia):
                ea, eb = ia[k], ib[k]
                dep = ea.deprecated_date if ea.deprecated_date == eb.deprecated_date else None
                merged.append(ea.model_copy(update={"deprecated_date": dep, "notes": None}))
        return AgreementResult(agreed, merged, only_a, only_b, mismatched)


# ---------------------------------------------------------------- state


def load_verified(path: Path = VERIFIED_PATH) -> dict:
    return read_json(path, {"providers": {}})


def _real_entries(provider: dict) -> list[dict]:
    return [row for row in provider.get("entries", [])
            if not (row.get("notes") or "").startswith("Seed entry pending verification")]


def seed_providers(state: dict) -> list[str]:
    return sorted(p for p, v in state.get("providers", {}).items()
                  if v.get("seed") or (v.get("entries") and not _real_entries(v)))


def verified_entries(state: dict) -> list[DeprecationEntry]:
    out = []
    seeds = seed_providers(state)
    for p in PROVIDERS:
        if p in seeds:
            continue
        for raw in _real_entries(state.get("providers", {}).get(p, {})):
            out.append(DeprecationEntry.model_validate(raw))
    return sorted(out, key=deprecation_sort_key)


def last_verified_map(state: dict) -> dict[str, str]:
    return {
        p: v["last_verified"]
        for p, v in sorted(state.get("providers", {}).items())
        if v.get("last_verified") and p not in seed_providers(state)
    }


def _merge_provider(prev: dict, new_entries: list[DeprecationEntry]) -> list[dict]:
    """Union with previous verified entries (pages drop rows after shutdown)."""
    by_id: dict[str, dict] = {}
    if not prev.get("seed"):
        for raw in _real_entries(prev):
            by_id[AgreementValidator.canonical_id(raw["model_id"])] = raw
    for e in new_entries:
        by_id[AgreementValidator.canonical_id(e.model_id)] = e.model_dump(mode="json")
    return [by_id[k] for k in sorted(by_id)]


@dataclass
class ProviderOutcome:
    provider: str
    status: str  # unchanged | published | disagreement | error
    detail: str = ""


def process_provider(
    provider: str,
    pages: list[tuple[str, str]],
    state: dict,
    hashes: dict,
    extract_a: Extractor,
    extract_b: Extractor,
    force: bool = False,
    disagreements_dir: Path = DISAGREEMENTS_DIR,
) -> ProviderOutcome:
    now = iso_utc()
    prov_state = state.setdefault("providers", {}).setdefault(provider, {"entries": []})
    prov_state["last_attempted"] = now
    digest = content_hash(pages)
    if not force and hashes.get(provider) == digest and prov_state.get("outcome") not in {"error", "disagreement"}:
        prov_state["outcome"] = "unchanged"
        prov_state["last_verified"] = now
        return ProviderOutcome(provider, "unchanged")

    urls = [u for u, _ in pages]
    prompt = build_prompt(provider, pages)
    try:
        a = parse_extraction(provider, extract_a(prompt), urls)
        b = parse_extraction(provider, extract_b(prompt), urls)
    except (ExtractionError, subprocess.TimeoutExpired, OSError) as exc:
        log.warning("%s: extraction failed, keeping previous entries: %s", provider, exc)
        prov_state["outcome"] = "error"
        _log_disagreement(disagreements_dir, provider, {"error": str(exc)})
        return ProviderOutcome(provider, "error", str(exc))

    result = AgreementValidator.compare(a, b)
    if not result.agreed:
        log.warning("%s: extractors disagree, keeping previous entries: %s", provider, result.diff())
        prov_state["outcome"] = "disagreement"
        _log_disagreement(disagreements_dir, provider, result.diff())
        return ProviderOutcome(provider, "disagreement", json.dumps(result.diff()))

    prov_state["entries"] = _merge_provider(prov_state, result.entries)
    prov_state.pop("seed", None)
    prov_state["outcome"] = "published"
    prov_state["last_verified"] = now
    prov_state["last_changed"] = now
    hashes[provider] = digest
    return ProviderOutcome(provider, "published", f"{len(result.entries)} entries")


def _log_disagreement(directory: Path, provider: str, diff: dict) -> None:
    stamp = utc_now().strftime("%Y-%m-%dT%H%M%SZ")
    write_json(directory / f"{stamp}-{provider}.json", {"provider": provider, **diff})


# ---------------------------------------------------------------- main


def run(
    providers: list[str],
    client: httpx.Client,
    extract_a: Extractor,
    extract_b: Extractor,
    force: bool = False,
    hashes_path: Path = HASHES_PATH,
    verified_path: Path = VERIFIED_PATH,
    disagreements_dir: Path = DISAGREEMENTS_DIR,
    sources: dict[str, list[str]] | None = None,
) -> list[ProviderOutcome]:
    sources = sources or SOURCES
    hashes = read_json(hashes_path, {})
    state = load_verified(verified_path)
    outcomes = []
    for provider in providers:
        try:
            pages = fetch_pages(client, sources[provider])
        except httpx.HTTPError as exc:
            log.warning("%s: fetch failed: %s", provider, exc)
            state["providers"].setdefault(provider, {"entries": []}).update(last_attempted=iso_utc(), outcome="error")
            outcomes.append(ProviderOutcome(provider, "error", f"fetch: {exc}"))
            continue
        outcome = process_provider(
            provider, pages, state, hashes, extract_a, extract_b, force, disagreements_dir
        )
        log.info("%s: %s %s", provider, outcome.status, outcome.detail)
        outcomes.append(outcome)
    write_json(hashes_path, hashes)
    write_json(verified_path, state)
    return outcomes


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Watch official deprecation pages.")
    ap.add_argument("--force", action="store_true", help="re-extract even if pages are unchanged")
    ap.add_argument("--provider", action="append", choices=PROVIDERS)
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    cfg = load_brand_config()
    providers = args.provider or list(PROVIDERS)
    with httpx.Client(
        timeout=45.0,
        follow_redirects=True,
        headers={"User-Agent": f"Mozilla/5.0 (compatible; tripwire-feed; +{cfg.site_url})"},
    ) as client:
        outcomes = run(
            providers,
            client,
            command_extractor(extractor_command("a")),
            command_extractor(extractor_command("b")),
            force=args.force,
        )
    summary = {o.provider: o.status for o in outcomes}
    write_json(STATE_DIR / "last_run_deprecations.json", {"at": iso_utc(), "outcomes": summary})
    print(json.dumps(summary, sort_keys=True))
    return int(any(o.status in {"error", "disagreement"} for o in outcomes))


if __name__ == "__main__":
    sys.exit(main())
