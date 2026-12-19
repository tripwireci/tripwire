"""Shared paths and brand configuration for the pipeline.

Everything domain-specific is read from config/tripwire.json and can be
overridden with environment variables.
"""

from __future__ import annotations

import json
import os
import shlex
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

REPO_ROOT = Path(os.environ.get("TRIPWIRE_ROOT", Path(__file__).resolve().parent.parent))
DATA_DIR = Path(os.environ.get("TRIPWIRE_DATA_DIR", REPO_ROOT / "data"))
STATE_DIR = Path(os.environ.get("TRIPWIRE_STATE_DIR", DATA_DIR / "state"))
KEYS_DIR = Path(os.environ.get("TRIPWIRE_KEYS_DIR", REPO_ROOT / "keys"))
DOCS_DIR = REPO_ROOT / "docs"
PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"
SCHEMA_VERSION = "1.0"

# Dual-extractor commands. Each must read the full prompt on stdin and print
# the model answer on stdout. Set TRIPWIRE_EXTRACTOR_A_CMD and
# TRIPWIRE_EXTRACTOR_B_CMD (shell-quoted strings) on the pipeline host.


def extractor_command(which: str) -> list[str]:
    env_name = f"TRIPWIRE_EXTRACTOR_{which.upper()}_CMD"
    value = os.environ.get(env_name, "").strip()
    return shlex.split(value)


@dataclass(frozen=True)
class BrandConfig:
    brand: str = "Tripwire"
    domain: str = "tripwireci.com"
    site_url: str = "https://tripwireci.com"
    api_url: str = "https://api.tripwireci.com"
    support_email: str = "support@tripwireci.com"
    from_email: str = "Tripwire <hello@tripwireci.com>"
    refund_window_days: int = 30
    stale_after_hours: int = 72
    extra: dict = field(default_factory=dict)


def load_brand_config(path: Path | None = None) -> BrandConfig:
    path = path or REPO_ROOT / "config" / "tripwire.json"
    raw: dict = json.loads(path.read_text()) if path.exists() else {}
    domain = os.environ.get("TRIPWIRE_DOMAIN", raw.get("domain", "tripwireci.com"))
    domain_overridden = "TRIPWIRE_DOMAIN" in os.environ

    def pick(env: str, key: str, derived: str) -> str:
        if env in os.environ:
            return os.environ[env]
        if domain_overridden:
            return derived
        return raw.get(key, derived)

    return BrandConfig(
        brand=raw.get("brand", "Tripwire"),
        domain=domain,
        site_url=pick("TRIPWIRE_SITE_URL", "siteUrl", f"https://{domain}"),
        api_url=pick("TRIPWIRE_API_URL", "apiUrl", f"https://api.{domain}"),
        support_email=pick("TRIPWIRE_SUPPORT_EMAIL", "supportEmail", f"support@{domain}"),
        from_email=pick("TRIPWIRE_FROM_EMAIL", "fromEmail", f"Tripwire <hello@{domain}>"),
        refund_window_days=int(raw.get("refundWindowDays", 30)),
        stale_after_hours=int(raw.get("staleAfterHours", 72)),
        extra=raw,
    )


def utc_now() -> datetime:
    return datetime.now(UTC).replace(microsecond=0)


def iso_utc(dt: datetime | None = None) -> str:
    return (dt or utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(path: Path, default):
    if not path.exists():
        return default
    return json.loads(path.read_text())


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n")
    tmp.replace(path)
