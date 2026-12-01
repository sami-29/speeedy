"""Every English voice in the pinned Kokoro-82M revision, and the files the image bakes in."""

import re

from speeedy_voice.assets import FILES, REVISION
from speeedy_voice.voices import VOICES


def test_the_count():
    assert len(VOICES) == 28
    assert sum(v.startswith("a") for v in VOICES) == 20
    assert sum(v.startswith("b") for v in VOICES) == 8
    assert list(VOICES) == sorted(set(VOICES))


def test_assets_are_pinned_to_one_revision():
    assert re.fullmatch(r"[0-9a-f]{40}", REVISION)
    assert set(FILES) == {"config.json", "kokoro-v1_0.pth", *(f"voices/{v}.pt" for v in VOICES)}
