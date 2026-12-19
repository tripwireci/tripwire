import pytest
from pydantic import ValidationError

from pipeline.schema import Bundle, DeprecationEntry, DeprecationFeed, LicenceFlipEntry, SignedBundle


def _dep(**over):
    base = {
        "provider": "openai",
        "model_id": "gpt-4-32k",
        "shutdown_date": "2025-06-06",
        "source_url": "https://platform.openai.com/docs/deprecations",
    }
    return {**base, **over}


def test_fixture_feed_validates(fixture_feed):
    deps = [DeprecationEntry.model_validate(e) for e in fixture_feed["deprecations"]]
    flips = [LicenceFlipEntry.model_validate(e) for e in fixture_feed["licence_flips"]]
    assert {d.provider for d in deps} == {
        "openai", "anthropic", "google", "aws_bedrock", "azure_openai", "mistral", "cohere"
    }
    assert len(flips) == 5


def test_minimal_entry_defaults():
    e = DeprecationEntry.model_validate(_dep())
    assert e.replacement is None and e.deprecated_date is None and e.notes is None


@pytest.mark.parametrize(
    "over",
    [
        {"provider": "huggingface"},
        {"shutdown_date": "2025/06/06"},
        {"shutdown_date": "2025-13-01"},
        {"shutdown_date": "June 6 2025"},
        {"deprecated_date": "2025-6-1"},
        {"source_url": "not a url"},
        {"model_id": ""},
        {"model_id": "gpt 4"},
        {"unexpected": "field"},
    ],
)
def test_invalid_entries_rejected(over):
    with pytest.raises(ValidationError):
        DeprecationEntry.model_validate(_dep(**over))


def test_replacement_placeholders_become_none():
    for v in ["", "none", "N/A", "-", "null"]:
        assert DeprecationEntry.model_validate(_dep(replacement=v)).replacement is None


def test_licence_severity_enum():
    raw = {
        "ecosystem": "npm", "package": "x", "from_version": "1.0.0", "to_version": "2.0.0",
        "from_licence": "MIT", "to_licence": "BUSL-1.1", "detected_date": "2025-01-01",
        "severity": "critical", "source_url": "https://www.npmjs.com/package/x",
    }
    with pytest.raises(ValidationError):
        LicenceFlipEntry.model_validate(raw)
    raw["severity"] = "high"
    assert LicenceFlipEntry.model_validate(raw).severity == "high"
    raw["ecosystem"] = "maven"
    with pytest.raises(ValidationError):
        LicenceFlipEntry.model_validate(raw)


def test_feed_and_bundle_models(fixture_feed):
    feed = DeprecationFeed(generated_at="2025-06-01T06:00:00Z", entries=fixture_feed["deprecations"])
    assert feed.schema_version == "1.0"
    with pytest.raises(ValidationError):
        DeprecationFeed(generated_at="2025-06-01", entries=[])
    bundle = Bundle(
        generated_at="2025-06-01T06:00:00Z",
        deprecations=fixture_feed["deprecations"],
        licence_flips=fixture_feed["licence_flips"],
    )
    sb = SignedBundle(bundle=bundle, signature="c2ln", public_key_hex="00" * 32)
    assert sb.algorithm == "ed25519"
    dumped = bundle.model_dump(mode="json")
    assert dumped["deprecations"][0]["source_url"].startswith("https://")
