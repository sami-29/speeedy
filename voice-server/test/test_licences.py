"""The GPL check over installed Python packages and the native libraries they ship."""

from pathlib import Path

import pytest

from speeedy_voice.licences import problems


def dist(site: Path, name: str, *metadata: str, files: dict[str, bytes] | None = None):
    info = site / f"{name.replace('-', '_')}-1.0.dist-info"
    info.mkdir(parents=True)
    lines = ["Metadata-Version: 2.4", f"Name: {name}", "Version: 1.0", *metadata]
    (info / "METADATA").write_text("\n".join(lines) + "\n", encoding="utf-8")
    record = [f"{info.name}/METADATA,,"]
    for path, content in (files or {}).items():
        (site / path).parent.mkdir(parents=True, exist_ok=True)
        (site / path).write_bytes(content)
        record.append(f"{path},,")
    (info / "RECORD").write_text("\n".join(record) + "\n", encoding="utf-8")


def named(found: list[str]) -> list[str]:
    return sorted(line.split(":")[0] for line in found)


@pytest.mark.parametrize(
    "metadata",
    [
        "License-Expression: MIT",
        "License-Expression: Apache-2.0 OR BSD-2-Clause",
        "License-Expression: MIT OR GPL-3.0-or-later",
        "License-Expression: BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0",
        "License-Expression: Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSL-1.0",
        "Classifier: License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)",
        "License: Apache 2.0 License",
        "License: 3-Clause BSD License",
        "License: MPL-2.0 AND MIT",
        "Classifier: License :: OSI Approved :: The Unlicense (Unlicense)",
    ],
)
def test_permissive_licences_pass(tmp_path, metadata):
    dist(tmp_path, "fine", metadata)
    assert problems([tmp_path]) == []


@pytest.mark.parametrize(
    "metadata",
    [
        "License-Expression: GPL-3.0-or-later",
        "License-Expression: MIT AND GPL-2.0",
        "License-Expression: AGPL-3.0",
        "Classifier: License :: OSI Approved :: GNU General Public License v3 or later (GPLv3+)",
        "Classifier: License :: OSI Approved :: GNU Affero General Public License v3",
        "License: GPL",
        # LGPL passes only for named packages.
        "Classifier: License :: OSI Approved :: GNU Lesser General Public License v3 (LGPLv3)",
        # An allowlist: a licence the check does not know, or none at all, fails.
        "License: Commercial",
        "Summary: says nothing about a licence",
    ],
)
def test_other_licences_fail(tmp_path, metadata):
    dist(tmp_path, "bad", metadata)
    assert named(problems([tmp_path])) == ["bad"]


def test_gpl_wins_over_a_permissive_classifier(tmp_path):
    dist(
        tmp_path,
        "bad",
        "Classifier: License :: OSI Approved :: MIT License",
        "License-Expression: GPL-3.0-only",
    )
    assert named(problems([tmp_path])) == ["bad"]


def test_the_phonemizers_misaki_en_brings_are_banned_by_name(tmp_path):
    for name in ("phonemizer-fork", "espeakng-loader", "phonemizer", "py-espeak-ng"):
        dist(tmp_path, name, "License-Expression: MIT")
    assert named(problems([tmp_path])) == [
        "espeakng-loader",
        "phonemizer",
        "phonemizer-fork",
        "py-espeak-ng",
    ]


def test_named_lgpl_package(tmp_path):
    dist(tmp_path, "num2words", "License: LGPL")
    assert problems([tmp_path]) == []


@pytest.mark.parametrize(
    "path",
    [
        "av.libs/libx264-d6533a8d.so.165",
        "av.libs/libx265-eebb7db1.so.217",
        "pkg/libespeak-ng.so.1",
        "av.libs/libx264-165-abc.dll",
    ],
)
def test_bundled_gpl_libraries_fail_whatever_the_metadata_says(tmp_path, path):
    dist(tmp_path, "av", "License-Expression: BSD-3-Clause", files={path: b"\x7fELF"})
    assert any("libx26" in p or "espeak" in p for p in problems([tmp_path]))


def test_a_gpl_ffmpeg_build_fails(tmp_path):
    native = tmp_path / "ffmpeg" / "lib"
    native.mkdir(parents=True)
    (native / "libavcodec.so.63").write_bytes(b"x\0libavcodec license: GPL version 3 or later\0x")
    assert any("libavcodec" in p for p in problems([tmp_path / "site"], [tmp_path / "ffmpeg"]))


def test_an_lgpl_ffmpeg_build_passes(tmp_path):
    native = tmp_path / "ffmpeg" / "lib"
    native.mkdir(parents=True)
    (native / "libavcodec.so.63").write_bytes(
        b"x\0libavcodec license: LGPL version 2.1 or later\0x"
    )
    assert problems([tmp_path / "site"], [tmp_path / "ffmpeg"]) == []


def test_a_native_dir_with_no_ffmpeg_fails(tmp_path):
    # A check that finds nothing to check must not pass.
    (tmp_path / "empty").mkdir()
    assert problems([tmp_path / "site"], [tmp_path / "empty"]) != []


def test_the_lock_names_no_gpl_phonemizer():
    lock = (Path(__file__).resolve().parent.parent / "uv.lock").read_text(encoding="utf-8")
    assert 'name = "phonemizer' not in lock
    assert "espeak" not in lock
