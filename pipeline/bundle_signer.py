"""Ed25519 signing for the Tripwire feed bundle.

Commands:
    python -m pipeline.bundle_signer init-keys [--force]
    python -m pipeline.bundle_signer publish [--generated-at 2026-01-01T00:00:00Z]
    python -m pipeline.bundle_signer verify [--bundle data/bundle.json --sig data/bundle.sig --public-key data/public-key.pem]

The signature covers the exact bytes of bundle.json, which is written in
canonical form (sorted keys, compact separators, UTF-8, no trailing newline).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from .config import DATA_DIR, KEYS_DIR, SCHEMA_VERSION, STATE_DIR, iso_utc, read_json
from .deprecation_watcher import last_verified_map, load_verified, seed_providers, verified_entries
from .licence_scanner import HISTORY_VERSION, merge_flips
from .schema import Bundle, DeprecationFeed, LicenceFlipFeed

PRIVATE_KEY_PATH = KEYS_DIR / "signing-key.pem"
PUBLIC_KEY_PEM = DATA_DIR / "public-key.pem"
PUBLIC_KEY_HEX = DATA_DIR / "public-key.hex"


def canonical_json(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


# ---------------------------------------------------------------- keys


def generate_keypair(
    private_path: Path = PRIVATE_KEY_PATH,
    public_pem: Path = PUBLIC_KEY_PEM,
    public_hex: Path = PUBLIC_KEY_HEX,
    force: bool = False,
) -> Ed25519PublicKey:
    if private_path.exists() and not force:
        raise FileExistsError(f"{private_path} exists; pass --force to rotate")
    key = Ed25519PrivateKey.generate()
    private_path.parent.mkdir(parents=True, exist_ok=True)
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    fd = os.open(private_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(pem)
    pub = key.public_key()
    write_public_key(pub, public_pem, public_hex)
    return pub


def write_public_key(pub: Ed25519PublicKey, pem_path: Path, hex_path: Path) -> None:
    pem_path.parent.mkdir(parents=True, exist_ok=True)
    pem_path.write_bytes(
        pub.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    )
    hex_path.write_text(public_key_hex(pub) + "\n")


def public_key_hex(pub: Ed25519PublicKey) -> str:
    return pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw).hex()


def load_private_key(path: Path = PRIVATE_KEY_PATH) -> Ed25519PrivateKey:
    """Load from TRIPWIRE_SIGNING_KEY (PEM text, for CI) or the keys/ file."""
    env = os.environ.get("TRIPWIRE_SIGNING_KEY")
    data = env.encode() if env else path.read_bytes()
    key = serialization.load_pem_private_key(data, password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise TypeError("signing key is not Ed25519")
    return key


def load_public_key(path: Path = PUBLIC_KEY_PEM) -> Ed25519PublicKey:
    text = path.read_text().strip()
    if "BEGIN PUBLIC KEY" in text:
        key = serialization.load_pem_public_key(text.encode())
    else:
        key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(text))
    if not isinstance(key, Ed25519PublicKey):
        raise TypeError("public key is not Ed25519")
    return key


# ---------------------------------------------------------------- bundle


def build_bundle(generated_at: str | None = None, state_dir: Path = STATE_DIR) -> Bundle:
    state = load_verified(state_dir / "verified_deprecations.json")
    flips_state = read_json(state_dir / "licence_flips.json", {"entries": []})
    if flips_state.get("history_version") != HISTORY_VERSION:
        flips_state = {}
    flips = merge_flips(flips_state.get("entries", []), [])
    last_verified = last_verified_map(state)
    if flips_state.get("last_verified"):
        last_verified["licence_flips"] = flips_state["last_verified"]
    return Bundle(
        schema_version=SCHEMA_VERSION,
        generated_at=generated_at or iso_utc(),
        last_verified=last_verified,
        seed_providers=seed_providers(state),
        deprecations=verified_entries(state),
        licence_flips=flips,
    )


def sign_bytes(data: bytes, key: Ed25519PrivateKey) -> str:
    return base64.b64encode(key.sign(data)).decode("ascii")


def publish(
    bundle: Bundle,
    key: Ed25519PrivateKey,
    out_dir: Path = DATA_DIR,
) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = canonical_json(bundle.model_dump(mode="json"))
    bundle_path = out_dir / "bundle.json"
    sig_path = out_dir / "bundle.sig"
    bundle_path.write_bytes(payload)
    sig_path.write_text(sign_bytes(payload, key) + "\n")

    dep_feed = DeprecationFeed(
        seed_providers=bundle.seed_providers,
        generated_at=bundle.generated_at, last_verified=bundle.last_verified, entries=bundle.deprecations
    )
    lic_feed = LicenceFlipFeed(
        generated_at=bundle.generated_at,
        last_verified=bundle.last_verified.get("licence_flips"),
        entries=bundle.licence_flips,
    )
    for name, feed in (("deprecations.json", dep_feed), ("licence-flips.json", lic_feed)):
        (out_dir / name).write_text(
            json.dumps(feed.model_dump(mode="json"), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
        )
    write_public_key(key.public_key(), out_dir / "public-key.pem", out_dir / "public-key.hex")
    return bundle_path, sig_path


def verify_bundle(
    bundle_path: Path = DATA_DIR / "bundle.json",
    sig_path: Path = DATA_DIR / "bundle.sig",
    public_key_path: Path = PUBLIC_KEY_PEM,
) -> Bundle:
    """Verify the detached signature, then parse. Raises InvalidSignature on tamper."""
    data = bundle_path.read_bytes()
    sig = base64.b64decode(sig_path.read_text().strip(), validate=True)
    load_public_key(public_key_path).verify(sig, data)
    return Bundle.model_validate_json(data)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Sign and verify the Tripwire feed bundle.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    k = sub.add_parser("init-keys")
    k.add_argument("--force", action="store_true")
    p = sub.add_parser("publish")
    p.add_argument("--generated-at")
    p.add_argument("--out-dir", type=Path, default=DATA_DIR)
    v = sub.add_parser("verify")
    v.add_argument("--bundle", type=Path, default=DATA_DIR / "bundle.json")
    v.add_argument("--sig", type=Path, default=DATA_DIR / "bundle.sig")
    v.add_argument("--public-key", type=Path, default=PUBLIC_KEY_PEM)
    args = ap.parse_args(argv)

    if args.cmd == "init-keys":
        pub = generate_keypair(force=args.force)
        print(f"public key: {public_key_hex(pub)}")
        return 0
    if args.cmd == "publish":
        bundle = build_bundle(args.generated_at)
        bpath, spath = publish(bundle, load_private_key(), args.out_dir)
        print(f"wrote {bpath} and {spath}: {len(bundle.deprecations)} deprecations, {len(bundle.licence_flips)} licence flips")
        return 0
    try:
        bundle = verify_bundle(args.bundle, args.sig, args.public_key)
    except (InvalidSignature, ValueError) as exc:
        print(f"INVALID: {exc.__class__.__name__}", file=sys.stderr)
        return 1
    print(f"OK: signature valid, generated_at {bundle.generated_at}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
