"""Heartbeat for the 72h dead-man switch.

    python -m pipeline.heartbeat beat --job deprecations
    python -m pipeline.heartbeat check [--max-age-hours 72] [--file data/heartbeat.json]

`check` exits 0 when fresh, 1 when stale or missing. The published copy at
<site>/data/heartbeat.json lets the backup scheduler detect a missed window.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .config import DATA_DIR, iso_utc, read_json, write_json

REQUIRED_JOBS = ("deprecations", "licences", "publish")
HEARTBEAT_PATH = DATA_DIR / "heartbeat.json"


def beat(job: str, path: Path = HEARTBEAT_PATH, now: datetime | None = None) -> dict:
    data = read_json(path, {"jobs": {}})
    stamp = iso_utc(now)
    data.setdefault("jobs", {})[job] = stamp
    data["last_beat"] = stamp
    write_json(path, data)
    return data


def parse_ts(value: str) -> datetime:
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)


def age_hours(data: dict, now: datetime | None = None, job: str | None = None) -> float | None:
    if job is None:
        ages = [age_hours(data, now, name) for name in REQUIRED_JOBS]
        return None if None in ages else max(ages)
    ts = data.get("jobs", {}).get(job)
    if not ts:
        return None
    try:
        return ((now or datetime.now(UTC)) - parse_ts(ts)) / timedelta(hours=1)
    except (TypeError, ValueError):
        return None


def is_fresh(data: dict, max_age_hours: float = 72, now: datetime | None = None, job: str | None = None) -> bool:
    if job is None:
        return all(is_fresh(data, max_age_hours, now, name) for name in REQUIRED_JOBS)
    age = age_hours(data, now, job)
    return age is not None and -5 / 60 <= age <= max_age_hours


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Heartbeat for the dead-man switch.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("beat")
    b.add_argument("--job", required=True)
    b.add_argument("--file", type=Path, default=HEARTBEAT_PATH)
    c = sub.add_parser("check")
    c.add_argument("--max-age-hours", type=float, default=72)
    c.add_argument("--job")
    c.add_argument("--file", type=Path, default=HEARTBEAT_PATH)
    args = ap.parse_args(argv)

    if args.cmd == "beat":
        print(json.dumps(beat(args.job, args.file), sort_keys=True))
        return 0
    data = read_json(args.file, {})
    age = age_hours(data, job=args.job)
    jobs = {name: is_fresh(data, args.max_age_hours, job=name)
            for name in ([args.job] if args.job else REQUIRED_JOBS)}
    fresh = all(jobs.values())
    print(json.dumps({"fresh": fresh, "jobs": jobs, "age_hours": None if age is None else round(age, 2)}))
    return 0 if fresh else 1


if __name__ == "__main__":
    sys.exit(main())
