"""Unit tests for pre-generated sample document audio synthesis (FakeModel, no weights)."""

import io

import av
import numpy as np

from speeedy_voice.audio import SAMPLE_RATE
from speeedy_voice.sample_audio import SentenceInput, synthesize_document
from speeedy_voice.words import tokenize


def _decode(data: bytes) -> np.ndarray:
    with av.open(io.BytesIO(data)) as container:
        return np.concatenate([f.to_ndarray().reshape(-1) for f in container.decode(audio=0)])


def test_synthesize_document_produces_decodable_aac_and_exact_word_timings(synthesizer):
    sentences = [
        SentenceInput("Welcome to Speeedy", block_break_after=True),
        SentenceInput("This is a sample.", block_break_after=False),
        SentenceInput("Press Pause whenever you like.", block_break_after=True),
    ]

    result = synthesize_document(synthesizer, sentences, voice="af_heart", speed=1.0)

    samples = _decode(result.audio)
    assert abs(samples.size / SAMPLE_RATE - result.seconds) <= 1024 / SAMPLE_RATE
    assert len(result.sentences) == len(sentences)

    prev_end = 0.0
    for item, timed in zip(sentences, result.sentences, strict=True):
        assert timed["text"] == item.text
        assert prev_end <= timed["start"] < timed["end"] <= result.seconds
        words = tokenize(item.text)
        assert len(timed["words"]) == len(words)
        duration = round(timed["end"] - timed["start"], 3)
        prev_word = 0.0
        for offset, w_start, w_end in timed["words"]:
            assert isinstance(offset, int)
            assert prev_word <= w_start <= w_end <= duration + 0.002
            prev_word = w_start
        prev_end = timed["end"]
