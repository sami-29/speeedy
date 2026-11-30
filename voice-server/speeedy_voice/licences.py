"""Fails when the image would hold GPL code.

    python -m speeedy_voice.licences [native library directory ...]

It reads every installed Python package's metadata against an allowlist (a licence it does
not know fails too), and looks at the native libraries packages ship, because metadata can
be wrong about them: PyAV's wheel says BSD and carries an FFmpeg built with x264 and x265.
The directories given are scanned too, and each must hold an LGPL FFmpeg.

It does not cover the Debian base image, whose system tools are GPL and run as separate
programs.
"""

import re
import sys
import sysconfig
from importlib import metadata
from pathlib import Path

BANNED_NAMES = re.compile(r"espeak|phonemizer", re.IGNORECASE)
# LGPL is not GPL, but each package under it is let in by name.
LGPL_PACKAGES = {
    "num2words": "LGPL-2.1, imported unmodified by misaki and gruut",
}
PERMISSIVE = {
    "0bsd", "3-clause bsd license", "apache 2.0", "apache 2.0 license", "apache license",
    "apache license 2.0", "apache software license", "apache-2.0", "bsd", "bsd license",
    "bsd-2-clause", "bsd-3-clause", "bsl-1.0", "cc0-1.0", "cnri-python", "isc",
    "isc license", "isc license (iscl)", "mit", "mit license", "mit-0",
    "mozilla public license 2.0 (mpl 2.0)", "mpl-2.0", "psf-2.0",
    "python software foundation license", "the unlicense (unlicense)", "unlicense", "zlib",
}  # fmt: skip
GPL_CLASSIFIER = re.compile(r"GNU (Affero )?General Public|GNU Affero")
GPL_LIBRARIES = ("libx264", "libx265", "libxvid", "libvidstab", "librubberband",
                 "libespeak", "libfdk")  # fmt: skip
SHARED_LIBRARY = re.compile(r"\.(so|dll|dylib|pyd)(\.|$)", re.IGNORECASE)
# What each FFmpeg library says about its own build.
FFMPEG_LICENCE = re.compile(rb"lib(?:av|sw|postproc)[a-z]* license: ([^\x00]+)")
FFMPEG_LIBRARY = re.compile(r"^(lib)?(avcodec|avformat|avutil|avfilter|avdevice|sw[a-z]+)\b")


def _allowed(expression: str) -> bool:
    """True when some choice of an SPDX-like expression is permissive throughout."""
    # A classifier's name has brackets of its own, so try the whole thing first.
    if expression.strip().lower() in PERMISSIVE:
        return True
    # Mixed AND and OR with brackets is not worked out here: it fails.
    if " OR " in expression and " AND " in expression and "(" in expression:
        return False
    for choice in expression.replace("(", " ").replace(")", " ").split(" OR "):
        parts = (p.split(" WITH ")[0].strip().lower() for p in choice.split(" AND "))
        if all(p in PERMISSIVE for p in parts):
            return True
    return False


def _licence_problem(name: str, meta) -> str | None:
    expression = (meta.get("License-Expression") or "").strip()
    classifiers = [
        c.split("::")[-1].strip()
        for c in meta.get_all("Classifier") or []
        if c.startswith("License ::")
    ]
    if expression:
        found = [expression]
    elif classifiers:
        found = classifiers
    else:
        found = [(meta.get("License") or "").strip().split("\n")[0]]
    said = " / ".join(f or "no licence declared" for f in found)
    if " OR " not in expression and any(GPL_CLASSIFIER.search(c) for c in classifiers):
        return f"{name}: {' / '.join(classifiers)}"
    if name.lower() in LGPL_PACKAGES and all("LGPL" in f or "Lesser" in f for f in found):
        return None
    return None if all(_allowed(f) for f in found) else f"{name}: {said}"


def _library_problems(owner: str, path: Path) -> list[str]:
    name = path.name.lower()
    if not SHARED_LIBRARY.search(name):
        return []
    if any(banned in name for banned in GPL_LIBRARIES):
        return [f"{owner}: ships {path.name}, a GPL library"]
    if not FFMPEG_LIBRARY.match(name) or not path.is_file():
        return []
    said = (m.decode(errors="replace") for m in FFMPEG_LICENCE.findall(path.read_bytes()))
    return [f"{owner}: {path.name} is built as {s}" for s in said if not s.startswith("LGPL")]


def problems(site_dirs, native_dirs=()) -> list[str]:
    found: set[str] = set()
    for dist in metadata.distributions(path=[str(d) for d in site_dirs]):
        name = dist.metadata["Name"]
        if BANNED_NAMES.search(name):
            found.add(f"{name}: banned (GPL phonemizer)")
            continue
        licence = _licence_problem(name, dist.metadata)
        if licence:
            found.add(licence)
        if dist.files is None:
            found.add(f"{name}: no list of its files to look through")
        for file in dist.files or []:
            found.update(_library_problems(name, Path(dist.locate_file(file))))
    for directory in native_dirs:
        files = [p for p in Path(directory).rglob("*") if p.is_file()]
        codecs = [p for p in files if "avcodec" in p.name and SHARED_LIBRARY.search(p.name)]
        # A scan that finds nothing to read must not pass.
        if not any(FFMPEG_LICENCE.search(p.read_bytes()) for p in codecs):
            found.add(f"{directory}: no libavcodec there says what licence it was built under")
        for path in files:
            found.update(_library_problems(str(directory), path))
    return sorted(found)


def main(native_dirs: list[str]) -> int:
    site_dirs = list({sysconfig.get_path("purelib"), sysconfig.get_path("platlib")})
    count = sum(1 for _ in metadata.distributions(path=site_dirs))
    found = problems(site_dirs, native_dirs)
    if count == 0:
        found.append("no installed packages found")
    for line in found:
        print(line)
    print(f"licence check: {count} packages, {len(found)} problems")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
