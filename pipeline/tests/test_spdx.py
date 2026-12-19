import pytest

from pipeline import spdx


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("MIT", "MIT"),
        ("MIT License", "MIT"),
        ("The MIT License", "MIT"),
        ("Apache 2.0", "Apache-2.0"),
        ("Apache License 2.0", "Apache-2.0"),
        ("Apache Software License", "Apache-2.0"),
        ("apache-2.0", "Apache-2.0"),
        ("BSD", "BSD-3-Clause"),
        ("BSD 3-Clause License", "BSD-3-Clause"),
        ("ISC License", "ISC"),
        ("BSL-1.1", "BUSL-1.1"),
        ("Business Source License 1.1", "BUSL-1.1"),
        ("BSL-1.0", "BSL-1.0"),
        ("SSPL", "SSPL-1.0"),
        ("Server Side Public License", "SSPL-1.0"),
        ("Elastic License 2.0", "Elastic-2.0"),
        ("AGPL-3.0", "AGPL-3.0-only"),
        ("AGPL-3.0-only", "AGPL-3.0-only"),
        ("GPLv3", "GPL-3.0-only"),
        ("PolyForm-Noncommercial-1.0.0", "PolyForm-Noncommercial-1.0.0"),
        ("UNLICENSED", "LicenseRef-Proprietary"),
        ("SEE LICENSE IN LICENSE.md", "LicenseRef-See-File"),
        ("MIT/Apache-2.0", "Apache-2.0 OR MIT"),
        ("(MIT OR Apache-2.0)", "Apache-2.0 OR MIT"),
        ("Apache-2.0 OR MIT", "Apache-2.0 OR MIT"),
        ({"type": "MIT", "url": "https://x"}, "MIT"),
        ([{"type": "MIT"}, {"type": "Apache 2.0"}], "Apache-2.0 OR MIT"),
        (None, "NOASSERTION"),
        ("", "NOASSERTION"),
    ],
)
def test_normalise(raw, expected):
    assert spdx.normalise(raw) == expected


@pytest.mark.parametrize(
    "expr,cat",
    [
        ("MIT", "permissive"),
        ("BSL-1.0", "permissive"),
        ("MPL-2.0", "weak_copyleft"),
        ("AGPL-3.0-only", "copyleft"),
        ("BUSL-1.1", "source_available"),
        ("SSPL-1.0", "source_available"),
        ("Elastic-2.0", "source_available"),
        ("PolyForm-Shield-1.0.0", "source_available"),
        ("FSL-1.1-MIT", "source_available"),
        ("LicenseRef-Proprietary", "proprietary"),
        ("AGPL-3.0-only OR MIT", "permissive"),
        ("Elastic-2.0 OR SSPL-1.0", "source_available"),
        ("MIT AND SSPL-1.0", "source_available"),
        ("LicenseRef-Weird", "unknown"),
    ],
)
def test_classify(expr, cat):
    assert spdx.classify(expr) == cat


@pytest.mark.parametrize(
    "old,new,sev",
    [
        ("MIT", "MIT License", None),
        ("MIT OR Apache-2.0", "Apache-2.0 OR MIT", None),
        ("MIT", "BSL-1.1", "high"),
        ("MIT", "NOASSERTION", None),
        ("NOASSERTION", "MIT", None),
        ("MIT", "Sustainable-Use-License-1.0", "high"),
        ("MIT", "Fair-Code", "high"),
        ("MIT", "Commons-Clause", "high"),
        ("MIT", "FSL-1.1-MIT", "high"),
        ("Apache-2.0", "FSL-1.1-Apache-2.0", "high"),
        ("MIT", "BUSL-1.1", "high"),
        ("Apache-2.0", "SSPL-1.0", "high"),
        ("Apache-2.0", "Elastic-2.0 OR SSPL-1.0", "high"),
        ("BSD-3-Clause", "AGPL-3.0-only", "high"),
        ("ISC", "PolyForm-Noncommercial-1.0.0", "high"),
        ("MIT", "UNLICENSED", "high"),
        ("AGPL-3.0-only", "BUSL-1.1", "high"),
        ("MIT", "MPL-2.0", "medium"),
        ("MIT", "Some Custom Licence", "medium"),
        ("MIT", "Apache-2.0", "info"),
        ("BUSL-1.1", "Apache-2.0", "info"),
    ],
)
def test_flip_severity(old, new, sev):
    assert spdx.flip_severity(old, new) == sev


def test_generic_file_references():
    url = "https://www.highcharts.com/license"
    assert spdx.flip_severity("LicenseRef-See-File", url) is None
    assert spdx.flip_severity(url, "https://example.org/LICENSE.md") is None
    for licence in ("SSPL-1.0", "GPL-3.0-only", "LicenseRef-Proprietary"):
        assert spdx.flip_severity(url, licence) is not None


def test_file_pointer_requires_review():
    ref = "LicenseRef-See-File"
    assert spdx.classify(ref) == "unknown"
    assert spdx.flip_severity("MIT", "SEE LICENSE IN LICENSE.md") == "medium"
    assert spdx.flip_severity(ref, "BUSL-1.1") == "medium"
