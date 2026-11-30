import json
from functools import cache
from pathlib import Path

import numpy as np
import pytest

FIXTURES = Path(__file__).resolve().parent / "fixtures"
SAMPLES_PER_FRAME = 600


def fixture(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


VOCAB: dict[str, int] = fixture("vocab.json")


class FakeModel:
    """Stands in for Kokoro: every input id lasts three frames, and the audio is a tone.

    Like the real model, it returns one duration per id (two pads included) and 600 samples
    per frame at 24 kHz.
    """

    vocab = VOCAB

    def __init__(self):
        self.calls: list[tuple[str, str, float]] = []

    def run(self, phonemes: str, voice: str, speed: float):
        assert 0 < len(phonemes) <= 510, len(phonemes)
        assert all(c in VOCAB for c in phonemes)
        self.calls.append((phonemes, voice, speed))
        durations = [3] * (len(phonemes) + 2)
        t = np.arange(sum(durations) * SAMPLES_PER_FRAME) / 24_000
        return (0.2 * np.sin(2 * np.pi * 220 * t)).astype(np.float32), durations


@cache
def g2p(british: bool = False):
    """One G2P per accent for the whole run: loading spaCy and the lexicons takes seconds."""
    from speeedy_voice.g2p import G2P

    return G2P(VOCAB, british=british)


@pytest.fixture
def model():
    return FakeModel()


@pytest.fixture
def synthesizer(model):
    from speeedy_voice.synth import Synthesizer

    return Synthesizer(model)
