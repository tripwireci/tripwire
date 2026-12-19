import json
from pathlib import Path

import pytest

from pipeline.licence_scanner import HISTORY_VERSION

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def fixture_feed() -> dict:
    return json.loads((ROOT / "fixtures" / "feed.json").read_text())


@pytest.fixture
def state_dir(tmp_path: Path, fixture_feed: dict) -> Path:
    """A temporary state dir populated with the fixture feed."""
    d = tmp_path / "state"
    d.mkdir()
    providers: dict = {}
    for e in fixture_feed["deprecations"]:
        providers.setdefault(e["provider"], {"entries": [], "last_verified": "2025-06-01T06:00:00Z"})
        providers[e["provider"]]["entries"].append(e)
    (d / "verified_deprecations.json").write_text(json.dumps({"providers": providers}))
    (d / "licence_flips.json").write_text(
        json.dumps({"history_version": HISTORY_VERSION, "entries": fixture_feed["licence_flips"], "last_verified": "2025-06-01T03:00:00Z"})
    )
    return d
