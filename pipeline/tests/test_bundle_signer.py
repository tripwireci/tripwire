import base64
import json

import pytest
from cryptography.exceptions import InvalidSignature

from pipeline import bundle_signer as bs


@pytest.fixture
def keys(tmp_path):
    priv = tmp_path / "keys" / "signing-key.pem"
    pem = tmp_path / "pub" / "public-key.pem"
    hexf = tmp_path / "pub" / "public-key.hex"
    bs.generate_keypair(priv, pem, hexf)
    return priv, pem, hexf


def test_canonical_json_is_sorted_and_compact():
    assert bs.canonical_json({"b": 1, "a": {"d": [1, 2], "c": "é"}}) == '{"a":{"c":"é","d":[1,2]},"b":1}'.encode()


def test_keypair_files(keys):
    priv, pem, hexf = keys
    assert (priv.stat().st_mode & 0o777) == 0o600
    assert "BEGIN PUBLIC KEY" in pem.read_text()
    assert len(hexf.read_text().strip()) == 64
    with pytest.raises(FileExistsError):
        bs.generate_keypair(priv, pem, hexf)


def test_publish_and_verify_roundtrip(tmp_path, keys, state_dir):
    priv, pem, hexf = keys
    bundle = bs.build_bundle("2025-06-01T06:30:00Z", state_dir)
    assert len(bundle.deprecations) == 13 and len(bundle.licence_flips) == 5
    assert bundle.last_verified["licence_flips"] == "2025-06-01T03:00:00Z"
    out = tmp_path / "out"
    bpath, spath = bs.publish(bundle, bs.load_private_key(priv), out)

    raw = bpath.read_bytes()
    assert raw == bs.canonical_json(json.loads(raw))  # canonical on disk
    assert not raw.endswith(b"\n")
    assert len(base64.b64decode(spath.read_text().strip())) == 64
    for name in ("deprecations.json", "licence-flips.json", "public-key.pem", "public-key.hex"):
        assert (out / name).exists()
    assert json.loads((out / "deprecations.json").read_text())["entries"][0]["shutdown_date"] == "2024-01-04"

    verified = bs.verify_bundle(bpath, spath, pem)
    assert verified.generated_at == "2025-06-01T06:30:00Z"
    # Raw hex public key also works.
    assert bs.verify_bundle(bpath, spath, hexf).schema_version == "1.0"


def test_deterministic_output(tmp_path, keys, state_dir):
    priv = bs.load_private_key(keys[0])
    a = bs.publish(bs.build_bundle("2025-06-01T00:00:00Z", state_dir), priv, tmp_path / "a")[0].read_bytes()
    b = bs.publish(bs.build_bundle("2025-06-01T00:00:00Z", state_dir), priv, tmp_path / "b")[0].read_bytes()
    assert a == b


def _published(tmp_path, keys, state_dir):
    bundle = bs.build_bundle("2025-06-01T06:30:00Z", state_dir)
    return bs.publish(bundle, bs.load_private_key(keys[0]), tmp_path / "out")


def test_tampered_bundle_rejected(tmp_path, keys, state_dir):
    bpath, spath = _published(tmp_path, keys, state_dir)
    bpath.write_bytes(bpath.read_bytes().replace(b"2025-06-06", b"2027-06-06"))
    with pytest.raises(InvalidSignature):
        bs.verify_bundle(bpath, spath, keys[1])


def test_wrong_key_rejected(tmp_path, keys, state_dir):
    bpath, spath = _published(tmp_path, keys, state_dir)
    other = tmp_path / "other"
    bs.generate_keypair(other / "k.pem", other / "p.pem", other / "p.hex")
    with pytest.raises(InvalidSignature):
        bs.verify_bundle(bpath, spath, other / "p.pem")


def test_truncated_signature_rejected(tmp_path, keys, state_dir):
    bpath, spath = _published(tmp_path, keys, state_dir)
    spath.write_text(base64.b64encode(b"x" * 10).decode())
    with pytest.raises(InvalidSignature):
        bs.verify_bundle(bpath, spath, keys[1])


def test_cli_verify_exit_codes(tmp_path, keys, state_dir, capsys):
    bpath, spath = _published(tmp_path, keys, state_dir)
    args = ["verify", "--bundle", str(bpath), "--sig", str(spath), "--public-key", str(keys[1])]
    assert bs.main(args) == 0
    bpath.write_bytes(bpath.read_bytes() + b" ")
    assert bs.main(args) == 1


def test_signing_key_from_env(monkeypatch, keys):
    monkeypatch.setenv("TRIPWIRE_SIGNING_KEY", keys[0].read_text())
    key = bs.load_private_key(keys[0].parent / "does-not-exist.pem")
    assert bs.public_key_hex(key.public_key()) == keys[2].read_text().strip()


def test_publication_excludes_seeds_and_legacy_flips(state_dir, keys, tmp_path):
    path = state_dir / "verified_deprecations.json"
    state = json.loads(path.read_text())
    providers = state["providers"]
    providers["openai"]["seed"] = True
    rows = providers["anthropic"]["entries"]
    rows.append(dict(rows[0], model_id="stale", notes="Seed entry pending verification against the official source."))
    path.write_text(json.dumps(state))
    flips = state_dir / "licence_flips.json"
    flips.write_text(json.dumps({"entries": json.loads(flips.read_text())["entries"]}))
    bundle = bs.build_bundle(state_dir=state_dir)
    assert not bundle.licence_flips and "licence_flips" not in bundle.last_verified
    assert bundle.seed_providers == ["openai"]
    bs.publish(bundle, bs.load_private_key(keys[0]), tmp_path)
    feed = json.loads((tmp_path / "deprecations.json").read_text())
    assert feed["seed_providers"] == ["openai"]
    assert "openai" not in feed["last_verified"]
    assert any(e["provider"] == "anthropic" for e in feed["entries"])
    assert all(e["provider"] != "openai" and e["model_id"] != "stale" for e in feed["entries"])
