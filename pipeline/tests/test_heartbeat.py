from datetime import UTC, datetime, timedelta

from pipeline import heartbeat as hb

T0 = datetime(2025, 6, 1, 6, 0, tzinfo=UTC)


def test_beat_and_freshness(tmp_path):
    path = tmp_path / "heartbeat.json"
    data = hb.beat("deprecations", path, now=T0)
    assert data["jobs"]["deprecations"] == "2025-06-01T06:00:00Z"
    assert not hb.is_fresh(data, now=T0)
    hb.beat("publish", path, now=T0)
    data = hb.beat("licences", path, now=T0)
    assert not hb.is_fresh(data, now=T0 - timedelta(minutes=6))
    assert hb.is_fresh(data, 72, now=T0 + timedelta(hours=71))
    assert not hb.is_fresh(data, 72, now=T0 + timedelta(hours=73))
    assert hb.is_fresh(data, 72, now=T0 + timedelta(hours=1), job="deprecations")
    assert not hb.is_fresh(data, 72, now=T0, job="missing")


def test_missing_heartbeat_is_stale(tmp_path):
    assert not hb.is_fresh({}, 72)
    assert hb.main(["check", "--file", str(tmp_path / "none.json")]) == 1


def test_cli_beat_then_check(tmp_path):
    path = tmp_path / "hb.json"
    assert hb.main(["beat", "--job", "licences", "--file", str(path)]) == 0
    assert hb.main(["check", "--file", str(path), "--max-age-hours", "1", "--job", "licences"]) == 0
