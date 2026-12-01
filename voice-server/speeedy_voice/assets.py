"""Kokoro-82M's files (Apache-2.0), pinned to one revision. The image downloads them while
it is built, so a cold start does not. No account is needed.

    python -m speeedy_voice.assets [directory]
"""

import sys
from pathlib import Path

from speeedy_voice.voices import VOICES

REPO = "hexgrad/Kokoro-82M"
REVISION = "f3ff3571791e39611d31c381e3a41a3af07b4987"
FILES: tuple[str, ...] = (
    "config.json",
    "kokoro-v1_0.pth",
    *(f"voices/{voice}.pt" for voice in VOICES),
)
DEFAULT_DIR = Path(__file__).resolve().parent.parent / ".cache" / "kokoro"


def download(directory: Path) -> None:
    from huggingface_hub import hf_hub_download

    for file in FILES:
        hf_hub_download(REPO, file, revision=REVISION, local_dir=directory)


if __name__ == "__main__":
    download(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_DIR)
