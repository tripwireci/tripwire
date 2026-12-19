"""Deterministic SPDX licence normalisation and classification.

No network, no heuristics beyond a curated alias table. Note the trap:
"BSL-1.0" is the Boost licence (permissive) while the Business Source
Licence is "BUSL-1.1"; registries frequently write the latter as "BSL-1.1".
"""

from __future__ import annotations

import re
from typing import Literal

Category = Literal[
    "permissive", "weak_copyleft", "copyleft", "source_available", "proprietary", "unknown"
]

# Lowercased alias -> canonical SPDX identifier.
_ALIASES: dict[str, str] = {
    "mit": "MIT",
    "mit license": "MIT",
    "the mit license": "MIT",
    "mit licence": "MIT",
    "expat": "MIT",
    "mit-0": "MIT-0",
    "isc": "ISC",
    "isc license": "ISC",
    "apache": "Apache-2.0",
    "apache 2": "Apache-2.0",
    "apache 2.0": "Apache-2.0",
    "apache-2": "Apache-2.0",
    "apache-2.0": "Apache-2.0",
    "apache2": "Apache-2.0",
    "apache license 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0",
    "apache software license": "Apache-2.0",
    "asl 2.0": "Apache-2.0",
    "bsd": "BSD-3-Clause",
    "bsd license": "BSD-3-Clause",
    "new bsd": "BSD-3-Clause",
    "bsd-3": "BSD-3-Clause",
    "bsd-3-clause": "BSD-3-Clause",
    "3-clause bsd": "BSD-3-Clause",
    "bsd 3-clause": "BSD-3-Clause",
    "bsd-2": "BSD-2-Clause",
    "bsd-2-clause": "BSD-2-Clause",
    "simplified bsd": "BSD-2-Clause",
    "0bsd": "0BSD",
    "unlicense": "Unlicense",
    "the unlicense": "Unlicense",
    "cc0": "CC0-1.0",
    "cc0-1.0": "CC0-1.0",
    "zlib": "Zlib",
    "boost": "BSL-1.0",
    "bsl-1.0": "BSL-1.0",
    "boost software license 1.0": "BSL-1.0",
    "psf": "PSF-2.0",
    "psf-2.0": "PSF-2.0",
    "python-2.0": "Python-2.0",
    "mpl-2.0": "MPL-2.0",
    "mpl 2.0": "MPL-2.0",
    "mozilla public license 2.0": "MPL-2.0",
    "lgpl": "LGPL-3.0-or-later",
    "lgpl-2.1": "LGPL-2.1-only",
    "lgpl-2.1-only": "LGPL-2.1-only",
    "lgpl-2.1-or-later": "LGPL-2.1-or-later",
    "lgpl-3.0": "LGPL-3.0-only",
    "lgpl-3.0-only": "LGPL-3.0-only",
    "lgpl-3.0-or-later": "LGPL-3.0-or-later",
    "lgplv3": "LGPL-3.0-only",
    "epl-2.0": "EPL-2.0",
    "gpl": "GPL-3.0-or-later",
    "gpl-2.0": "GPL-2.0-only",
    "gpl-2.0-only": "GPL-2.0-only",
    "gpl-2.0-or-later": "GPL-2.0-or-later",
    "gplv2": "GPL-2.0-only",
    "gpl-3.0": "GPL-3.0-only",
    "gpl-3.0-only": "GPL-3.0-only",
    "gpl-3.0-or-later": "GPL-3.0-or-later",
    "gplv3": "GPL-3.0-only",
    "agpl": "AGPL-3.0-only",
    "agpl-3.0": "AGPL-3.0-only",
    "agpl-3.0-only": "AGPL-3.0-only",
    "agpl-3.0-or-later": "AGPL-3.0-or-later",
    "agplv3": "AGPL-3.0-only",
    "gnu affero general public license v3": "AGPL-3.0-only",
    "busl-1.1": "BUSL-1.1",
    "bsl-1.1": "BUSL-1.1",
    "bsl 1.1": "BUSL-1.1",
    "business source license 1.1": "BUSL-1.1",
    "business source license": "BUSL-1.1",
    "sspl": "SSPL-1.0",
    "sspl-1.0": "SSPL-1.0",
    "server side public license": "SSPL-1.0",
    "server side public license v1": "SSPL-1.0",
    "elastic-2.0": "Elastic-2.0",
    "elastic license 2.0": "Elastic-2.0",
    "elv2": "Elastic-2.0",
    "fsl-1.1-mit": "FSL-1.1-MIT",
    "fsl-1.1-apache-2.0": "FSL-1.1-ALv2",
    "fsl-1.1-alv2": "FSL-1.1-ALv2",
    "functional source license": "FSL-1.1-MIT",
    "polyform-noncommercial-1.0.0": "PolyForm-Noncommercial-1.0.0",
    "polyform noncommercial 1.0.0": "PolyForm-Noncommercial-1.0.0",
    "polyform-small-business-1.0.0": "PolyForm-Small-Business-1.0.0",
    "polyform-shield-1.0.0": "PolyForm-Shield-1.0.0",
    "polyform-perimeter-1.0.0": "PolyForm-Perimeter-1.0.0",
    "polyform-internal-use-1.0.0": "PolyForm-Internal-Use-1.0.0",
    "commons clause": "LicenseRef-Commons-Clause",
    "commons-clause": "LicenseRef-Commons-Clause",
    "sustainable-use-license-1.0": "LicenseRef-Sustainable-Use-1.0",
    "fair-code": "Fair-Code",
    "sustainable use license": "LicenseRef-Sustainable-Use-1.0",
    "sul-1.0": "LicenseRef-Sustainable-Use-1.0",
    "unlicensed": "LicenseRef-Proprietary",
    "proprietary": "LicenseRef-Proprietary",
    "commercial": "LicenseRef-Proprietary",
    "": "NOASSERTION",
    "unknown": "NOASSERTION",
    "noassertion": "NOASSERTION",
}

_PERMISSIVE = {
    "MIT", "MIT-0", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD",
    "Unlicense", "CC0-1.0", "Zlib", "BSL-1.0", "PSF-2.0", "Python-2.0", "BlueOak-1.0.0",
}
_WEAK_COPYLEFT = {
    "MPL-2.0", "LGPL-2.1-only", "LGPL-2.1-or-later", "LGPL-3.0-only", "LGPL-3.0-or-later",
    "EPL-2.0",
}
_COPYLEFT = {
    "GPL-2.0-only", "GPL-2.0-or-later", "GPL-3.0-only", "GPL-3.0-or-later",
    "AGPL-3.0-only", "AGPL-3.0-or-later",
}
_SOURCE_AVAILABLE_PREFIXES = ("PolyForm-", "FSL-1.1")
_SOURCE_AVAILABLE = {
    "Fair-Code", "BUSL-1.1", "SSPL-1.0", "Elastic-2.0",
    "LicenseRef-Commons-Clause", "LicenseRef-Sustainable-Use-1.0",
}

_RANK: dict[str, int] = {
    "permissive": 0,
    "weak_copyleft": 1,
    "copyleft": 2,
    "source_available": 3,
    "proprietary": 4,
    "unknown": 2,
}

_TOKEN_RE = re.compile(r"\(|\)|\bAND\b|\bOR\b|\bWITH\b", re.IGNORECASE)


def _normalise_id(raw: str) -> str:
    s = raw.strip().strip('"').strip("'").strip()
    key = re.sub(r"\s+", " ", s.lower())
    key = key.removesuffix(" license").strip() if key not in _ALIASES and key.endswith(" license") else key
    if key in _ALIASES:
        return _ALIASES[key]
    if s.lower().startswith("see license in") or s.lower().startswith("see licence in"):
        return "LicenseRef-See-File"
    if s.lower().startswith("licenseref-"):
        return s
    # Already a well-formed SPDX-ish id: keep original casing.
    if re.fullmatch(r"[A-Za-z0-9.+-]+", s):
        return s
    return "LicenseRef-" + re.sub(r"[^A-Za-z0-9.]+", "-", s).strip("-")


def normalise(raw: str | dict | list | None) -> str:
    """Normalise a registry licence field to a canonical SPDX expression."""
    if raw is None:
        return "NOASSERTION"
    if isinstance(raw, dict):  # legacy npm {"type": "MIT", "url": ...}
        return normalise(raw.get("type"))
    if isinstance(raw, list):  # legacy npm "licenses": [{type}, ...]
        parts = [normalise(x) for x in raw]
        return _join("OR", parts) if parts else "NOASSERTION"
    text = str(raw).strip()
    if not text:
        return "NOASSERTION"
    # crates.io historic "MIT/Apache-2.0" form.
    if "/" in text and " " not in text and not text.lower().startswith("http"):
        return _join("OR", [_normalise_id(p) for p in text.split("/") if p])
    # Simple SPDX expressions with AND / OR (parentheses are flattened).
    if re.search(r"\b(AND|OR)\b", text, re.IGNORECASE):
        flat = text.replace("(", " ").replace(")", " ")
        if re.search(r"\bAND\b", flat, re.IGNORECASE) and re.search(r"\bOR\b", flat, re.IGNORECASE):
            # Mixed expressions keep their structure but normalise identifiers.
            tokens = [t for t in re.split(r"(\(|\)|\s+)", text) if t and not t.isspace()]
            out = []
            for t in tokens:
                if t in "()" or t.upper() in {"AND", "OR", "WITH"}:
                    out.append(t.upper() if t not in "()" else t)
                else:
                    out.append(_normalise_id(t))
            return " ".join(out).replace("( ", "(").replace(" )", ")")
        op = "AND" if re.search(r"\bAND\b", flat, re.IGNORECASE) else "OR"
        parts = re.split(rf"\s+{op}\s+", flat.strip(), flags=re.IGNORECASE)
        return _join(op, [_normalise_id(p) for p in parts if p.strip()])
    return _normalise_id(text)


def _join(op: str, parts: list[str]) -> str:
    uniq = sorted(set(parts))
    return uniq[0] if len(uniq) == 1 else f" {op} ".join(uniq)


def _ids(expr: str) -> tuple[str, list[str]]:
    flat = expr.replace("(", " ").replace(")", " ")
    if re.search(r"\bAND\b", flat):
        return "AND", [p for p in re.split(r"\s+AND\s+|\s+OR\s+", flat.strip()) if p]
    if re.search(r"\bOR\b", flat):
        return "OR", [p for p in re.split(r"\s+OR\s+", flat.strip()) if p]
    return "", [flat.strip()]


def classify_id(spdx_id: str) -> Category:
    base = spdx_id.split(" WITH ")[0].strip()
    if base in _PERMISSIVE:
        return "permissive"
    if base in _WEAK_COPYLEFT:
        return "weak_copyleft"
    if base in _COPYLEFT:
        return "copyleft"
    if base in _SOURCE_AVAILABLE or base.startswith(_SOURCE_AVAILABLE_PREFIXES):
        return "source_available"
    if base == "LicenseRef-Proprietary":
        return "proprietary"
    return "unknown"


def classify(expr: str) -> Category:
    """Classify an expression. OR takes the most permissive option, AND the most restrictive."""
    op, ids = _ids(expr)
    cats = [classify_id(i) for i in ids]
    if op == "OR":
        return min(cats, key=lambda c: _RANK[c])
    return max(cats, key=lambda c: _RANK[c])


def _file_reference(value: str) -> bool:
    return value.lower() == "licenseref-see-file" or bool(re.fullmatch(
        r"LicenseRef-https?-[a-z0-9.-]+-licen[cs]e(?:\.(?:txt|md|html))?", value, re.I
    ))


def is_material_change(old: str, new: str) -> bool:
    a, b = normalise(old), normalise(new)
    return a != b and not (_file_reference(a) and _file_reference(b))


def flip_severity(old: str, new: str) -> str | None:
    """Return high / medium / info for a licence change, or None when unchanged."""
    old_n, new_n = normalise(old), normalise(new)
    if not is_material_change(old, new) or "NOASSERTION" in (old_n, new_n):
        return None
    old_c, new_c = classify(old_n), classify(new_n)
    if old_c == "unknown" or new_c == "unknown":
        return "medium"
    delta = _RANK[new_c] - _RANK[old_c]
    if delta <= 0:
        return "info"
    if old_c in {"permissive", "weak_copyleft"} and new_c in {
        "copyleft", "source_available", "proprietary"
    }:
        return "high"
    if new_c in {"source_available", "proprietary"}:
        return "high"
    return "medium"
