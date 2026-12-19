"""Deterministic licence-flip scanner for npm, PyPI and crates.io.

No language models are involved: registry metadata is fetched, licences are
normalised with pipeline.spdx, and consecutive versions are diffed against
data/state/licence_snapshot.json.

Usage:
    python -m pipeline.licence_scanner [--watchlist data/watchlist.json] [--limit N]
"""

from __future__ import annotations

import argparse
import logging
import re
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import httpx
from packaging.version import InvalidVersion, Version

from . import spdx
from .config import DATA_DIR, STATE_DIR, iso_utc, load_brand_config, read_json, utc_now, write_json
from .schema import LicenceFlipEntry, licence_sort_key

log = logging.getLogger("tripwire.licences")

ECOSYSTEMS = ("npm", "pypi", "crates")
SNAPSHOT_PATH = STATE_DIR / "licence_snapshot.json"
FLIPS_STATE_PATH = STATE_DIR / "licence_flips.json"
WATCHLIST_PATH = DATA_DIR / "watchlist.json"
HISTORY_VERSION = 4


def _version(value: str) -> Version | None:
    try:
        return Version(value)
    except InvalidVersion:
        return None


def _stable(versions: list[VersionInfo], ecosystem: str) -> list[VersionInfo]:
    releases = {}
    for item in versions:
        version = _version(item.version)
        if version and not version.is_prerelease and (ecosystem == "pypi" or not re.search(r"[-+]", item.version)):
            releases[version] = item
    return [releases[key] for key in sorted(releases)]


def _increasing(old: str, new: str) -> bool:
    start, end = _version(old), _version(new)
    return start is not None and end is not None and start < end


_PYPI_CLASSIFIER_MAP = {
    "MIT License": "MIT",
    "Apache Software License": "Apache-2.0",
    "BSD License": "BSD-3-Clause",
    "ISC License (ISCL)": "ISC",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "GNU Affero General Public License v3": "AGPL-3.0-only",
    "GNU Affero General Public License v3 or later (AGPLv3+)": "AGPL-3.0-or-later",
    "GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
    "GNU General Public License v2 (GPLv2)": "GPL-2.0-only",
    "GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
    "Python Software Foundation License": "PSF-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
    "Other/Proprietary License": "LicenseRef-Proprietary",
}


@dataclass(frozen=True)
class VersionInfo:
    version: str
    licence: str  # normalised SPDX expression
    published: str  # ISO date YYYY-MM-DD ("" when unknown)


def normalise_package(ecosystem: str, name: str) -> str:
    name = name.strip()
    if ecosystem == "pypi":
        return re.sub(r"[-_.]+", "-", name).lower()
    if ecosystem == "crates":
        return name.lower()
    return name


def package_url(ecosystem: str, package: str, version: str) -> str:
    if ecosystem == "npm":
        return f"https://www.npmjs.com/package/{package}/v/{version}"
    if ecosystem == "pypi":
        return f"https://pypi.org/project/{package}/{version}/"
    return f"https://crates.io/crates/{package}/{version}"


def load_watchlist(path: Path = WATCHLIST_PATH, extra_files: list[str] | None = None) -> dict[str, list[str]]:
    """Load the curated watchlist plus optional "<ecosystem>:<file>" top-package lists."""
    raw = read_json(path, {})
    out: dict[str, list[str]] = {eco: [] for eco in ECOSYSTEMS}
    for eco in ECOSYSTEMS:
        for pkg in raw.get(eco, []):
            out[eco].append(normalise_package(eco, pkg))
    for spec in extra_files or []:
        eco, _, file = spec.partition(":")
        if eco not in ECOSYSTEMS:
            raise ValueError(f"unknown ecosystem in {spec!r}")
        for line in Path(file).read_text().splitlines():
            line = line.split("#", 1)[0].strip()
            if line:
                out[eco].append(normalise_package(eco, line))
    return {eco: sorted(set(pkgs)) for eco, pkgs in out.items()}


# ---------------------------------------------------------------- fetchers


def _get_json(client: httpx.Client, url: str, retries: int = 3) -> dict | None:
    for attempt in range(retries):
        try:
            resp = client.get(url)
        except httpx.HTTPError as exc:
            log.warning("fetch failed %s: %s", url, exc)
            time.sleep(min(2**attempt, 8) if attempt + 1 < retries else 0)
            continue
        if resp.status_code == 404:
            return None
        if resp.status_code == 429 or resp.status_code >= 500:
            time.sleep(min(2**attempt, 8) if attempt + 1 < retries else 0)
            continue
        resp.raise_for_status()
        return resp.json()
    raise httpx.HTTPError(f"registry retries exhausted for {url}")


def parse_npm(doc: dict) -> list[VersionInfo]:
    times = doc.get("time", {})
    out = []
    for ver, meta in (doc.get("versions") or {}).items():
        raw = meta.get("license", meta.get("licenses"))
        out.append(VersionInfo(ver, spdx.normalise(raw), str(times.get(ver, ""))[:10]))
    return sorted(out, key=lambda v: _version(v.version) or Version("0"))


def _pypi_licence(info: dict) -> str:
    expr = info.get("license_expression")
    if expr:
        return spdx.normalise(expr)
    lic = (info.get("license") or "").strip()
    if lic and len(lic) <= 80 and "\n" not in lic:
        return spdx.normalise(lic)
    for c in info.get("classifiers") or []:
        if c.startswith("License ::"):
            tail = c.split("::")[-1].strip()
            if tail in _PYPI_CLASSIFIER_MAP:
                return _PYPI_CLASSIFIER_MAP[tail]
    return "NOASSERTION"


def _fetch_pypi_history(
    client: httpx.Client, package: str, doc: dict, cache_path: Path, refresh: bool = False
) -> list[VersionInfo]:
    releases = []
    for raw, files in (doc.get("releases") or {}).items():
        version = _version(raw)
        files = [f for f in files or [] if not f.get("yanked")]
        if version is None or version.is_prerelease or not files:
            continue
        dates = [f.get("upload_time") or f.get("upload_time_iso_8601") for f in files]
        published = min((date[:10] for date in dates if date), default="")
        artifacts = sorted(f.get("filename", "") for f in files)
        releases.append((version, raw, published, artifacts))

    cache = read_json(cache_path, {})
    if cache.get("history_version") != HISTORY_VERSION:
        cache = {"history_version": HISTORY_VERSION, "packages": {}}
    licences = cache["packages"].setdefault(package, {})
    before = licences.copy()
    history = []
    try:
        for _, raw, published, artifacts in sorted(releases):
            if refresh or licences.get(raw, {}).get("artifacts") != artifacts:
                url = f"https://pypi.org/pypi/{package}/{quote(raw, safe='')}/json"
                release = _get_json(client, url)
                info = (release or {}).get("info")
                if not isinstance(info, dict) or _version(str(info.get("version"))) != _version(raw):
                    raise httpx.HTTPError(f"Missing or mismatched release metadata for {url}")
                licences[raw] = {"licence": _pypi_licence(info), "artifacts": artifacts}
            history.append(VersionInfo(raw, licences[raw]["licence"], published))
    finally:
        # Retain successful lookups even when a later release needs a retry.
        if licences != before:
            write_json(cache_path, cache)
    return history


def parse_crates(doc: dict) -> list[VersionInfo]:
    out = []
    for v in doc.get("versions") or []:
        if v.get("yanked"):
            continue
        out.append(VersionInfo(v["num"], spdx.normalise(v.get("license")), str(v.get("created_at", ""))[:10]))
    return sorted(out, key=lambda v: _version(v.version) or Version("0"))


def fetch_versions(
    client: httpx.Client, ecosystem: str, package: str, state_dir: Path = STATE_DIR, *, refresh: bool = False
) -> list[VersionInfo]:
    if ecosystem == "npm":
        doc = _get_json(client, f"https://registry.npmjs.org/{quote(package, safe='@')}")
        return parse_npm(doc) if doc else []
    if ecosystem == "pypi":
        doc = _get_json(client, f"https://pypi.org/pypi/{package}/json")
        if not doc:
            return []
        return _fetch_pypi_history(client, package, doc, state_dir / "pypi_version_licences.json", refresh)
    if ecosystem == "crates":
        doc = _get_json(client, f"https://crates.io/api/v1/crates/{package}")
        return parse_crates(doc) if doc else []
    raise ValueError(ecosystem)


# ---------------------------------------------------------------- diffing


def _make_entry(ecosystem: str, package: str, old: VersionInfo, new: VersionInfo, detected: str) -> LicenceFlipEntry | None:
    if not _increasing(old.version, new.version):
        return None
    sev = spdx.flip_severity(old.licence, new.licence)
    if sev is None:
        return None
    return LicenceFlipEntry(
        ecosystem=ecosystem,
        package=package,
        from_version=old.version,
        to_version=new.version,
        from_licence=old.licence,
        to_licence=new.licence,
        detected_date=detected,
        severity=sev,
        source_url=package_url(ecosystem, package, new.version),
        notes="Licence file needs review." if "LicenseRef-See-File" in (old.licence, new.licence) else f"{spdx.classify(old.licence)} -> {spdx.classify(new.licence)}",
    )


def history_flips(ecosystem: str, package: str, versions: list[VersionInfo]) -> list[LicenceFlipEntry]:
    """Every material licence change between consecutive stable versions."""
    stable = _stable(versions, ecosystem)
    out = []
    for prev, cur in zip(stable, stable[1:]):
        entry = _make_entry(ecosystem, package, prev, cur, cur.published or utc_now().date().isoformat())
        if entry:
            out.append(entry)
    return out


def diff_snapshot(
    snapshot: dict, ecosystem: str, package: str, versions: list[VersionInfo], today: str
) -> list[LicenceFlipEntry]:
    """Compare registry state to the snapshot and update the snapshot in place."""
    if not versions:
        return []
    key = f"{ecosystem}:{package}"
    stable = _stable(versions, ecosystem)
    if not stable:
        return []
    latest = stable[-1]
    prev = snapshot.get(key)
    flips: list[LicenceFlipEntry] = []
    if prev is None:
        if len(stable) > 1:
            flips = history_flips(ecosystem, package, stable)
    elif _increasing(latest.version, prev["version"]):
        return []
    elif _increasing(prev["version"], latest.version):
        old = VersionInfo(prev["version"], prev["licence"], prev.get("published", ""))
        for cur in stable:
            if _increasing(old.version, cur.version):
                entry = _make_entry(ecosystem, package, old, cur, today)
                if entry:
                    flips.append(entry)
                old = cur
    snapshot[key] = {"version": latest.version, "licence": latest.licence, "published": latest.published}
    return flips


def merge_flips(existing: list[dict], new: list[LicenceFlipEntry]) -> list[LicenceFlipEntry]:
    by_key: dict[tuple, LicenceFlipEntry] = {}
    for raw in existing:
        e = LicenceFlipEntry.model_validate(raw)
        if not _increasing(e.from_version, e.to_version) or not spdx.flip_severity(e.from_licence, e.to_licence):
            continue
        if "LicenseRef-See-File" in (e.from_licence, e.to_licence):
            e = e.model_copy(update={"severity": "medium", "notes": "Licence file needs review."})
        by_key[(e.ecosystem, e.package, e.to_version)] = e
    for e in new:
        by_key.setdefault((e.ecosystem, e.package, e.to_version), e)
    return sorted(by_key.values(), key=licence_sort_key)


def run(
    watchlist: dict[str, list[str]],
    client: httpx.Client,
    snapshot_path: Path = SNAPSHOT_PATH,
    flips_path: Path = FLIPS_STATE_PATH,
    today: str | None = None,
    rebuild: bool = False,
) -> list[LicenceFlipEntry]:
    today = today or utc_now().date().isoformat()
    # Explicit rebuilds refresh metadata. Automatic migrations can resume a partial cache.
    refresh = rebuild
    snapshot = {} if rebuild else read_json(snapshot_path, {})
    state = {} if rebuild else read_json(flips_path, {"entries": [], "last_verified": None})
    if (state.get("entries") or "history_version" in state) and state.get("history_version") != HISTORY_VERSION:
        log.info("Rebuilding legacy licence history")
        rebuild = True
        snapshot, state = {}, {}
    found: list[LicenceFlipEntry] = []
    skipped = False
    for eco in ECOSYSTEMS:
        for pkg in watchlist.get(eco, []):
            try:
                versions = fetch_versions(client, eco, pkg, snapshot_path.parent, refresh=refresh)
                if not versions:
                    raise httpx.HTTPError("no registry versions returned")
            except httpx.HTTPError as exc:
                if rebuild:
                    raise
                skipped = True
                log.warning("skip %s:%s: %s", eco, pkg, exc)
                continue
            flips = diff_snapshot(snapshot, eco, pkg, versions, today)
            for f in flips:
                log.info("flip %s:%s %s -> %s (%s)", eco, pkg, f.from_licence, f.to_licence, f.severity)
            found.extend(flips)
    if rebuild and not snapshot:
        raise ValueError("No stable releases found, refusing to replace licence history")
    merged = merge_flips(state.get("entries", []), found)
    write_json(snapshot_path, snapshot)
    stamp = iso_utc()
    write_json(flips_path, {
        "history_version": HISTORY_VERSION,
        "entries": [e.model_dump(mode="json") for e in merged],
        "last_attempted": stamp,
        "outcome": "error" if skipped else "verified",
        "last_verified": state.get("last_verified") if skipped else stamp,
    })
    return found


def make_client() -> httpx.Client:
    cfg = load_brand_config()
    return httpx.Client(
        timeout=30.0,
        follow_redirects=True,
        headers={"User-Agent": f"tripwire-licence-scanner (+{cfg.site_url})", "Accept": "application/json"},
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--watchlist", type=Path, default=WATCHLIST_PATH)
    ap.add_argument("--top", action="append", default=[], help="extra list as <ecosystem>:<file>")
    ap.add_argument("--limit", type=int, default=0, help="max packages per ecosystem (0 = all)")
    ap.add_argument("--rebuild", action="store_true", help="replace snapshot and flip history")
    args = ap.parse_args(argv)
    legacy = read_json(FLIPS_STATE_PATH, {})
    needs_rebuild = (legacy.get("entries") or "history_version" in legacy) and legacy.get("history_version") != HISTORY_VERSION
    if (args.rebuild or needs_rebuild) and args.limit:
        ap.error("--rebuild requires an unlimited scan")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    wl = load_watchlist(args.watchlist, args.top)
    if args.limit:
        wl = {k: v[: args.limit] for k, v in wl.items()}
    with make_client() as client:
        found = run(wl, client, rebuild=args.rebuild)
    log.info("licence scan complete: %d new flip(s)", len(found))
    return int(read_json(FLIPS_STATE_PATH, {}).get("outcome") == "error")


if __name__ == "__main__":
    sys.exit(main())
