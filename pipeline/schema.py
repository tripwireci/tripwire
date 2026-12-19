"""Pydantic v2 models for the Tripwire feeds."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, HttpUrl, field_validator

from .config import SCHEMA_VERSION

Provider = Literal[
    "openai", "anthropic", "google", "aws_bedrock", "azure_openai", "mistral", "cohere"
]
PROVIDERS: tuple[str, ...] = (
    "openai", "anthropic", "google", "aws_bedrock", "azure_openai", "mistral", "cohere"
)
Ecosystem = Literal["npm", "pypi", "crates"]
Severity = Literal["high", "medium", "info"]


def _iso_date(value: str) -> str:
    if not isinstance(value, str) or len(value) != 10:
        raise ValueError("expected ISO date YYYY-MM-DD")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"invalid ISO date {value!r}") from exc
    return value


def _iso_datetime(value: str) -> str:
    if not isinstance(value, str) or not value.endswith("Z") or "T" not in value:
        raise ValueError("expected UTC timestamp YYYY-MM-DDTHH:MM:SSZ")
    return value


IsoDate = Annotated[str, AfterValidator(_iso_date)]
IsoDateTime = Annotated[str, AfterValidator(_iso_datetime)]
NonEmpty = Annotated[str, Field(min_length=1, max_length=200)]


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DeprecationEntry(_Model):
    provider: Provider
    model_id: NonEmpty
    shutdown_date: IsoDate
    deprecated_date: IsoDate | None = None
    replacement: str | None = None
    source_url: HttpUrl
    notes: str | None = None

    @field_validator("model_id")
    @classmethod
    def _no_spaces(cls, v: str) -> str:
        if any(ch.isspace() for ch in v):
            raise ValueError("model_id must not contain whitespace")
        return v

    @field_validator("replacement")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        if v is None or not v.strip() or v.strip().lower() in {"none", "n/a", "null", "-"}:
            return None
        return v.strip()


class LicenceFlipEntry(_Model):
    ecosystem: Ecosystem
    package: NonEmpty
    from_version: NonEmpty
    to_version: NonEmpty
    from_licence: NonEmpty
    to_licence: NonEmpty
    detected_date: IsoDate
    severity: Severity
    source_url: HttpUrl
    notes: str | None = None


class DeprecationFeed(_Model):
    schema_version: str = SCHEMA_VERSION
    generated_at: IsoDateTime
    seed_providers: list[Provider] = Field(default_factory=list)
    last_verified: dict[str, IsoDateTime] = Field(default_factory=dict)
    entries: list[DeprecationEntry]


class LicenceFlipFeed(_Model):
    schema_version: str = SCHEMA_VERSION
    generated_at: IsoDateTime
    last_verified: IsoDateTime | None = None
    entries: list[LicenceFlipEntry]


class Bundle(_Model):
    schema_version: str = SCHEMA_VERSION
    generated_at: IsoDateTime
    seed_providers: list[Provider] = Field(default_factory=list)
    last_verified: dict[str, IsoDateTime] = Field(default_factory=dict)
    deprecations: list[DeprecationEntry]
    licence_flips: list[LicenceFlipEntry]


class SignedBundle(_Model):
    """A bundle together with its detached signature."""

    bundle: Bundle
    signature: str  # base64 Ed25519 signature over canonical bundle bytes
    public_key_hex: str
    algorithm: Literal["ed25519"] = "ed25519"


def deprecation_sort_key(e: DeprecationEntry) -> tuple:
    return (e.shutdown_date, e.provider, e.model_id)


def licence_sort_key(e: LicenceFlipEntry) -> tuple:
    return (e.detected_date, e.ecosystem, e.package, e.to_version)
