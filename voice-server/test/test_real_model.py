"""REAL-MODEL tests: Kokoro-82M's own weights, read from voice-server/.cache/kokoro.

Skipped when the weights are not there (`uv run python -m speeedy_voice.assets` fetches the
pinned revision, about 350 MB, with no account). `pnpm ci:local` sets
REQUIRE_KOKORO_ASSETS=1, which turns the skip into a failure.
"""

import io
import os
from pathlib import Path

import av
import numpy as np
import pytest
from conftest import VOCAB

from speeedy_voice.assets import DEFAULT_DIR, FILES
from speeedy_voice.words import tokenize

ROOT = Path(os.environ.get("KOKORO_DIR", DEFAULT_DIR))
TEXT = "On the 21st, we're \"done\" — mostly. The flumph isn't."


@pytest.fixture(scope="module")
def synthesizer():
    if not all((ROOT / f).is_file() for f in FILES):
        if os.environ.get("REQUIRE_KOKORO_ASSETS"):
            pytest.fail(f"Kokoro assets missing under {ROOT}")
        pytest.skip("Kokoro assets not downloaded")
    from speeedy_voice.model import KokoroModel
    from speeedy_voice.synth import Synthesizer

    return Synthesizer(KokoroModel(ROOT))


def decode(data):
    with av.open(io.BytesIO(data)) as container:
        return np.concatenate([f.to_ndarray().reshape(-1) for f in container.decode(audio=0)])


def test_the_vocabulary_the_other_tests_use_is_the_models(synthesizer):
    assert synthesizer.model.vocab == VOCAB


@pytest.mark.parametrize("voice", ["af_heart", "bm_george"])
def test_speech_with_a_time_for_every_word(synthesizer, voice):
    speech = synthesizer.synthesize(TEXT, voice, 1.0)
    samples = decode(speech.audio)
    assert abs(samples.size / 24_000 - speech.seconds) <= 1024 / 24_000
    assert 2.0 < speech.seconds < 8.0
    assert np.abs(samples).max() > 0.1
    words = tokenize(TEXT)
    assert len(speech.words) == len(words)
    last = 0.0
    for _, start, end in speech.words:
        assert last <= start < end <= speech.seconds
        last = start
    # The audio is loud inside the first word and quiet after the last one.
    first = speech.words[0]

    def rms(a, b):
        return float(np.sqrt(np.mean(samples[int(a * 24_000) : int(b * 24_000)] ** 2)))

    assert rms(first[1], first[2]) > rms(speech.seconds - 0.05, speech.seconds)


def test_faster_speed_gives_shorter_audio(synthesizer):
    slow = synthesizer.synthesize(TEXT, "af_heart", 1.0)
    fast = synthesizer.synthesize(TEXT, "af_heart", 1.5)
    assert fast.seconds < slow.seconds * 0.8


def test_every_voice_speaks(synthesizer):
    from speeedy_voice.voices import VOICES

    for voice in VOICES:
        assert synthesizer.synthesize("Hello.", voice, 1.0).seconds > 0.3, voice
