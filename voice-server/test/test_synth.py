"""Sentence to AAC and Word Timings, with a fake model in place of Kokoro."""

import io
import logging

import av
import numpy as np
import pytest

from speeedy_voice.audio import SAMPLE_RATE, encode_aac
from speeedy_voice.synth import NothingToSay
from speeedy_voice.words import tokenize

FRAME = 1024 / SAMPLE_RATE  # one AAC frame


def decode(data: bytes):
    with av.open(io.BytesIO(data)) as container:
        (stream,) = container.streams.audio
        info = (
            container.format.name,
            stream.codec_context.name,
            stream.codec_context.profile,
            stream.codec_context.sample_rate,
            stream.codec_context.channels,
        )
        samples = np.concatenate([f.to_ndarray().reshape(-1) for f in container.decode(stream)])
    return info, samples


def check_words(text, speech):
    words = tokenize(text)
    assert [w[0] for w in speech.words] == [w.start for w in words]
    last = 0.0
    for _, start, end in speech.words:
        assert last <= start <= end <= speech.seconds
        last = start


def test_audio_is_aac_lc_mono_at_about_32_kbps():
    t = np.arange(10 * SAMPLE_RATE) / SAMPLE_RATE
    noise = np.random.default_rng(0).normal(0, 0.05, t.size)
    data = encode_aac((0.3 * np.sin(2 * np.pi * 300 * t) + noise).astype(np.float32))
    info, samples = decode(data)
    assert info == ("mov,mp4,m4a,3gp,3g2,mj2", "aac", "LC", SAMPLE_RATE, 1)
    assert abs(samples.size / SAMPLE_RATE - 10) <= FRAME
    assert 24_000 <= len(data) * 8 / 10 <= 40_000


@pytest.mark.parametrize("length", [24_000, 30_001])
def test_a_sound_plays_when_it_was_made(length):
    # The encoder delays the audio by 1024 samples; the container has to say so, or every
    # word is highlighted 43 ms before it is heard.
    click = np.zeros(length, np.float32)
    click[12_000:12_050] = 0.9
    _, samples = decode(encode_aac(click))
    assert abs(int(np.argmax(np.abs(samples) > 0.2)) - 12_000) <= 8
    assert samples.size == length


def test_one_timed_word_per_text_word(synthesizer):
    text = 'On the 21st, we\'re "done" — mostly.'
    speech = synthesizer.synthesize(text, "af_heart", 1.0)
    check_words(text, speech)
    _, samples = decode(speech.audio)
    assert abs(samples.size / SAMPLE_RATE - speech.seconds) <= FRAME
    # The last word ends where the audio does, give or take the trailing pad.
    assert speech.seconds - speech.words[-1][2] <= 0.3


def test_offsets_are_utf16(synthesizer):
    text = "😀 Hello there."
    speech = synthesizer.synthesize(text, "af_heart", 1.0)
    assert speech.words[0][0] == 0
    assert speech.words[1][0] == 9  # after the emoji (2 units), a space and "Hello "


def test_the_voice_and_speed_reach_the_model(synthesizer, model):
    synthesizer.synthesize("Hi there.", "bm_george", 1.25)
    ((_, voice, speed),) = model.calls
    assert (voice, speed) == ("bm_george", 1.25)


def test_a_silent_word_is_logged_as_a_server_error(synthesizer, caplog):
    text = "The Ω flag."
    with caplog.at_level(logging.DEBUG):
        speech = synthesizer.synthesize(text, "af_heart", 1.0)
    check_words(text, speech)
    errors = [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR]
    assert errors == ["word-count-mismatch words=3 sounded=2"]


def test_a_clean_sentence_logs_nothing(synthesizer, caplog):
    with caplog.at_level(logging.DEBUG, logger="speeedy_voice"):
        synthesizer.synthesize("All good here.", "af_heart", 1.0)
    assert [r for r in caplog.records if r.name.startswith("speeedy_voice")] == []


def test_long_input_is_made_in_pieces_and_stays_in_step(synthesizer, model):
    text = ("The year 1987 brought 345678 remarkable considerations, apparently. " * 8)[:500]
    speech = synthesizer.synthesize(text, "af_heart", 1.0)
    assert len(model.calls) > 1
    check_words(text, speech)
    _, samples = decode(speech.audio)
    assert abs(samples.size / SAMPLE_RATE - speech.seconds) <= FRAME
    # Later pieces are placed after the earlier ones.
    assert speech.words[-1][1] > speech.seconds * 0.8


def test_one_word_longer_than_the_model_takes(synthesizer, model):
    text = "7" * 400
    speech = synthesizer.synthesize(text, "af_heart", 1.0)
    assert len(model.calls) > 1
    check_words(text, speech)


@pytest.mark.parametrize("text", ["", "   ", "— …", "日本"])
def test_text_with_nothing_to_say(synthesizer, text):
    with pytest.raises(NothingToSay):
        synthesizer.synthesize(text, "af_heart", 1.0)
