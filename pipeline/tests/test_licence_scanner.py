import json

import httpx
import pytest

from pipeline import licence_scanner as ls

NPM_DOC = {
    "name": "tw-canary-gridkit",
    "versions": {
        "2.4.0": {"license": "MIT"},
        "2.4.1": {"license": {"type": "MIT"}},
        "3.0.0-beta.1": {"license": "BSL-1.1"},
        "3.0.0": {"license": "BSL-1.1"},
        "3.0.1": {"license": "BUSL-1.1"},
    },
    "time": {
        "2.4.0": "2024-01-01T00:00:00Z",
        "2.4.1": "2024-06-01T00:00:00Z",
        "3.0.0-beta.1": "2025-04-01T00:00:00Z",
        "3.0.0": "2025-05-02T00:00:00Z",
        "3.0.1": "2025-05-10T00:00:00Z",
    },
}

CRATES_DOC = {
    "versions": [
        {"num": "0.9.0", "license": "Elastic-2.0", "created_at": "2025-05-20T10:00:00Z", "yanked": False},
        {"num": "0.8.3", "license": "MIT/Apache-2.0", "created_at": "2025-01-10T10:00:00Z", "yanked": False},
        {"num": "0.8.2", "license": "MIT OR Apache-2.0", "created_at": "2024-11-10T10:00:00Z", "yanked": False},
        {"num": "0.8.9", "license": "GPL-3.0-only", "created_at": "2025-02-01T00:00:00Z", "yanked": True},
    ]
}


def pypi_doc(version, licence=None, expression=None, classifiers=()):
    return {
        "info": {"version": version, "license": licence, "license_expression": expression,
                 "classifiers": list(classifiers)},
        "releases": {version: [{"upload_time": "2025-05-14T09:00:00"}]},
    }


def test_parse_npm_orders_by_publish_time():
    vs = ls.parse_npm(NPM_DOC)
    assert [v.version for v in vs] == ["2.4.0", "2.4.1", "3.0.0-beta.1", "3.0.0", "3.0.1"]
    assert vs[1].licence == "MIT" and vs[3].licence == "BUSL-1.1"


def test_history_flips_skips_prereleases_and_cosmetic_changes():
    flips = ls.history_flips("npm", "tw-canary-gridkit", ls.parse_npm(NPM_DOC))
    assert len(flips) == 1
    f = flips[0]
    assert (f.from_version, f.to_version, f.from_licence, f.to_licence, f.severity) == (
        "2.4.1", "3.0.0", "MIT", "BUSL-1.1", "high")
    assert f.detected_date == "2025-05-02"
    assert str(f.source_url) == "https://www.npmjs.com/package/tw-canary-gridkit/v/3.0.0"


def test_crates_history_ignores_yanked_and_normalises_slash_form():
    flips = ls.history_flips("crates", "tw-canary-vector", ls.parse_crates(CRATES_DOC))
    assert [(f.from_version, f.to_version, f.to_licence) for f in flips] == [("0.8.3", "0.9.0", "Elastic-2.0")]
    assert flips[0].from_licence == "Apache-2.0 OR MIT"


def test_pypi_licence_sources():
    assert ls._pypi_licence(pypi_doc("1.0", expression="SSPL-1.0")["info"]) == "SSPL-1.0"
    assert ls._pypi_licence(pypi_doc("1.0", licence="Apache 2.0")["info"]) == "Apache-2.0"
    long_text = "Permission is hereby granted...\n" * 20
    assert ls._pypi_licence(pypi_doc("1.0", licence=long_text,
                                  classifiers=["License :: OSI Approved :: MIT License"])["info"]) == "MIT"
    assert ls._pypi_licence(pypi_doc("1.0")["info"]) == "NOASSERTION"


def test_snapshot_diff_detects_new_flip_and_updates_snapshot():
    snap = {"pypi:tw-canary-queue": {"version": "1.9.0", "licence": "Apache-2.0", "published": ""}}
    vs = [ls.VersionInfo("2.0.0", "SSPL-1.0", "2025-05-14")]
    flips = ls.diff_snapshot(snap, "pypi", "tw-canary-queue", vs, "2025-05-14")
    assert len(flips) == 1 and flips[0].severity == "high"
    assert flips[0].from_version == "1.9.0" and flips[0].to_version == "2.0.0"
    assert snap["pypi:tw-canary-queue"]["version"] == "2.0.0"
    # Second run with identical data: nothing new.
    assert ls.diff_snapshot(snap, "pypi", "tw-canary-queue", vs, "2025-05-15") == []


def test_snapshot_diff_version_bump_same_licence_is_quiet():
    snap = {"npm:x": {"version": "1.0.0", "licence": "MIT"}}
    vs = [ls.VersionInfo("1.0.0", "MIT", "2024-01-01"), ls.VersionInfo("1.1.0", "MIT", "2024-02-01")]
    assert ls.diff_snapshot(snap, "npm", "x", vs, "2025-01-01") == []
    assert snap["npm:x"]["version"] == "1.1.0"


def test_snapshot_diff_walks_consecutive_versions_since_last_seen():
    snap = {"npm:tw-canary-gridkit": {"version": "2.4.0", "licence": "MIT"}}
    flips = ls.diff_snapshot(snap, "npm", "tw-canary-gridkit", ls.parse_npm(NPM_DOC), "2025-06-01")
    assert [(f.from_version, f.to_version) for f in flips] == [("2.4.1", "3.0.0")]
    assert flips[0].detected_date == "2025-06-01"


def test_merge_flips_dedupes():
    f = ls.history_flips("npm", "tw-canary-gridkit", ls.parse_npm(NPM_DOC))
    merged = ls.merge_flips([f[0].model_dump(mode="json")], f)
    assert len(merged) == 1


def test_watchlist_loader_normalises(tmp_path):
    wl = tmp_path / "wl.json"
    wl.write_text(json.dumps({"npm": ["react", "react"], "pypi": ["Django", "sentry_sdk"], "crates": ["Serde"]}))
    top = tmp_path / "top.txt"
    top.write_text("# comment\nRequests\n\n")
    out = ls.load_watchlist(wl, [f"pypi:{top}"])
    assert out == {"npm": ["react"], "pypi": ["django", "requests", "sentry-sdk"], "crates": ["serde"]}


def test_run_with_mock_registries(tmp_path):
    docs = {
        "registry.npmjs.org": NPM_DOC,
        "crates.io": CRATES_DOC,
        "pypi.org": pypi_doc("2.0.0", expression="SSPL-1.0"),
    }

    def handler(request: httpx.Request):
        if "missing" in request.url.path:
            return httpx.Response(404)
        return httpx.Response(200, json=docs[request.url.host])

    snap_path = tmp_path / "snap.json"
    snap_path.write_text(json.dumps({"pypi:tw-canary-queue": {"version": "1.9.0", "licence": "Apache-2.0"}}))
    flips_path = tmp_path / "flips.json"
    wl = {"npm": ["tw-canary-gridkit", "missing-pkg"], "pypi": ["tw-canary-queue"], "crates": ["tw-canary-vector"]}
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        found = ls.run(wl, client, snap_path, flips_path, today="2025-06-01")
    assert sorted((f.ecosystem, f.package) for f in found) == [
        ("crates", "tw-canary-vector"), ("npm", "tw-canary-gridkit"), ("pypi", "tw-canary-queue")]
    saved = json.loads(flips_path.read_text())
    assert len(saved["entries"]) == 3 and saved["last_verified"] is None
    assert saved["outcome"] == "error" and saved["last_attempted"]
    snap = json.loads(snap_path.read_text())
    assert snap["npm:tw-canary-gridkit"]["version"] == "3.0.1"
    assert "npm:missing-pkg" not in snap


def test_numeric_history_and_snapshot_backports():
    versions = [ls.VersionInfo(v, lic, "") for v, lic in [
        ("2.0.0", "BUSL-1.1"), ("1.10.0", "MIT"), ("1.9.0", "ISC"),
        ("1.0.2", "NOASSERTION"),
    ]]
    snap = {}
    flips = ls.diff_snapshot(snap, "npm", "x", versions, "2025-01-01")
    assert [(f.from_version, f.to_version) for f in flips] == [
        ("1.9.0", "1.10.0"), ("1.10.0", "2.0.0")]
    assert not ls.diff_snapshot(snap, "npm", "x", versions[1:], "2025-01-02")
    assert snap["npm:x"]["version"] == "2.0.0"


def test_rebuild_discards_cached_history(tmp_path):
    snap, flips = tmp_path / "snapshot", tmp_path / "flips"
    snap.write_text(json.dumps({"npm:x": {"version": "9.0.0", "licence": "MIT"}}))
    flips.write_text(json.dumps({"history_version": ls.HISTORY_VERSION, "entries": [{"stale": True}]}))
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=NPM_DOC))
    with httpx.Client(transport=transport) as client:
        ls.run({"npm": ["x"]}, client, snap, flips, rebuild=True)
    assert json.loads(snap.read_text())["npm:x"]["version"] == "3.0.1"
    assert len(json.loads(flips.read_text())["entries"]) == 1


def test_failed_legacy_rebuild_preserves_state(tmp_path):

    snap, flips = tmp_path / "snapshot", tmp_path / "flips"
    snap.write_text('{"npm:x": {}}')
    flips.write_text('{"entries": [{}]}')
    transport = httpx.MockTransport(lambda request: httpx.Response(403))
    with httpx.Client(transport=transport) as client, pytest.raises(httpx.HTTPError):
        ls.run({"npm": ["x"]}, client, snap, flips)
    assert snap.read_text() == '{"npm:x": {}}'
    assert flips.read_text() == '{"entries": [{}]}'


def test_pypi_history_and_cache(tmp_path):
    files = [{"upload_time": "2025-05-10"}, {"upload_time_iso_8601": "2025-05-02T00:00:00Z", "yanked": True}]
    releases = {"10": files, "2": files, "3rc1": files, "bad": files, "4": [], "5": [{"yanked": True}]}
    calls = []

    def handler(request):
        if request.url.path == "/pypi/demo/json":
            return httpx.Response(200, json={"releases": releases})
        version = request.url.path.split("/")[-2]
        calls.append(version)
        licence = {"2": "MIT", "10": "SSPL-1.0", "11": "MIT"}[version]
        return httpx.Response(200, json=pypi_doc(version, licence="ISC", expression=licence))

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        args = ({"pypi": ["demo"]}, client, tmp_path / "snapshot.json", tmp_path / "flips.json")
        (tmp_path / "pypi_version_licences.json").write_text('{"demo":{"2":"ISC"}}')
        args[3].write_text(json.dumps({"history_version": ls.HISTORY_VERSION - 1, "entries": []}))
        flip, = ls.run(*args)
        assert flip.from_licence == "MIT"
        assert (flip.from_version, flip.to_version, flip.severity) == ("2", "10", "high")
        assert str(flip.detected_date) == "2025-05-10"
        assert ls.run(*args) == []
        assert calls == ["2", "10"]
        calls.clear()
        assert ls.run(*args, rebuild=True) == [flip]
        releases["11"] = files
        assert ls.run(*args)[0].to_version == "11"
        assert calls == ["2", "10", "11"]
        calls.clear()
        releases["11"] = [*files, {"filename": "extra.whl"}]
        ls.run(*args)
        assert calls == ["11"]


def test_missing_pypi_release_skips_package_and_retries(tmp_path):
    def handler(request):
        if request.url.path == "/pypi/demo/2/json":
            return httpx.Response(404)
        return httpx.Response(200, json=pypi_doc("2", licence="MIT"))

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        args = ({"pypi": ["demo"]}, client, tmp_path / "snapshot.json", tmp_path / "flips.json")
        assert ls.run(*args) == []
        assert json.loads(args[2].read_text()) == {}
        with pytest.raises(httpx.HTTPError):
            ls.run(*args, rebuild=True)


def test_file_review_applies_to_new_and_historical_events():
    releases = [ls.VersionInfo("1.0.0", "MIT", ""), ls.VersionInfo("2.0.0", "LicenseRef-See-File", "")]
    event, = ls.diff_snapshot({}, "npm", "pkg", releases, "2025-01-01")
    old = dict(event.model_dump(mode="json"), severity="high", notes="proprietary")
    for item in (event, *ls.merge_flips([old], [])):
        assert item.severity == "medium"
        assert "file needs review" in item.notes
