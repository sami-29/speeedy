"""One sentence to audio and one Word Timing per text word.

Nothing here logs text: log lines carry fixed names and counts only.
"""

import logging
from typing import NamedTuple

import numpy as np

from speeedy_voice.audio import SAMPLE_RATE, encode_aac
from speeedy_voice.g2p import G2P
from speeedy_voice.timing import PhonemeToken, join_timestamps
from speeedy_voice.words import tokenize, utf16_offset

# The model takes at most 512 ids, two of them the pads.
MAX_PHONEMES = 510
# Phonemes that are not a sound of their own: a word made of these alone was not said.
_SILENT = frozenset(';:,.!?—…"“”() ')
_PAUSES = frozenset(";:,.!?—…")

logger = logging.getLogger("speeedy_voice")


class NothingToSay(Exception):
    pass


class Speech(NamedTuple):
    audio: bytes
    """AAC-LC in MP4."""
    words: list[tuple[int, float, float]]
    """For each text word: its UTF-16 offset in the sentence, and its start and end in
    seconds from the start of the audio."""
    seconds: float


class _Token(NamedTuple):
    phonemes: str
    whitespace: bool
    word: int


def _chunks(words: list[list[PhonemeToken]]) -> list[list[_Token]]:
    """Pieces the model can take, cut after a pause where there is one, else at a space."""
    tokens: list[_Token] = []
    for index, word in enumerate(words):
        for token in word:
            text = token.phonemes
            while len(text) >= MAX_PHONEMES:
                tokens.append(_Token(text[: MAX_PHONEMES - 1], False, index))
                text = text[MAX_PHONEMES - 1 :]
            tokens.append(_Token(text, token.whitespace, index))

    chunks: list[list[_Token]] = []
    while tokens:
        size = fits = 0
        for token in tokens:
            size += len(token.phonemes)
            if size > MAX_PHONEMES:
                break
            size += token.whitespace
            fits += 1
        cut = fits
        if fits < len(tokens):
            half = fits // 2
            pauses = [n for n in range(half, fits) if tokens[n].phonemes[-1:] in _PAUSES]
            spaces = [n for n in range(half, fits) if tokens[n].whitespace]
            cut = (pauses or spaces or [fits - 1])[-1] + 1
        chunk, tokens = tokens[:cut], tokens[cut:]
        chunk[-1] = chunk[-1]._replace(whitespace=False)
        if any(t.phonemes for t in chunk):
            chunks.append(chunk)
    return chunks


class Synthesizer:
    """`model` has a `vocab` and `run(phonemes, voice, speed)`, which returns the samples
    and one duration in frames per input id."""

    def __init__(self, model):
        self.model = model
        self._g2p: dict[bool, G2P] = {}

    def _g2p_for(self, british: bool) -> G2P:
        if british not in self._g2p:
            self._g2p[british] = G2P(self.model.vocab, british=british)
        return self._g2p[british]

    def warm(self) -> None:
        """Load both accents' lexicons, so the first sentence does not pay for it."""
        for british in (False, True):
            self._g2p_for(british)

    def synthesize_pcm(
        self, text: str, voice: str, speed: float
    ) -> tuple[np.ndarray, list[tuple[int, float, float]], float]:
        """Synthesize one sentence to raw mono 24 kHz float32 samples and Word Timings."""
        words = tokenize(text)
        if not words:
            raise NothingToSay
        # A voice's first letter is its accent: a for American, b for British.
        phonemized = self._g2p_for(voice.startswith("b")).phonemize(text, words)
        sounded = sum(
            any(c not in _SILENT for token in word for c in token.phonemes)
            for word in phonemized.words
        )
        if not sounded:
            raise NothingToSay
        if sounded != len(words):
            logger.error("word-count-mismatch words=%d sounded=%d", len(words), sounded)
        if phonemized.unaligned:
            logger.error("unaligned-tokens count=%d", phonemized.unaligned)

        pieces: list[np.ndarray] = []
        spans: list[list[float] | None] = [None] * len(words)
        done = 0
        for chunk in _chunks(phonemized.words):
            phonemes = "".join(t.phonemes + (" " if t.whitespace else "") for t in chunk)
            samples, durations = self.model.run(phonemes, voice, speed)
            if len(durations) != len(phonemes) + 2:
                raise RuntimeError("the model did not return one duration per id")
            offset = done / SAMPLE_RATE
            limit = len(samples) / SAMPLE_RATE
            tokens = [PhonemeToken(t.phonemes, t.whitespace) for t in chunk]
            for token, (start, end) in zip(chunk, join_timestamps(tokens, durations), strict=True):
                start, end = offset + min(start, limit), offset + min(end, limit)
                span = spans[token.word]
                if span is None:
                    spans[token.word] = [start, end]
                else:
                    span[1] = end
            pieces.append(samples)
            done += len(samples)

        seconds = round(done / SAMPLE_RATE, 3)
        timings = []
        last = 0.0
        for word, span in zip(words, spans, strict=True):
            # A word with no phonemes takes no time, where the one before it ended.
            start, end = (last, last) if span is None else (min(round(t, 3), seconds) for t in span)
            timings.append((utf16_offset(text, word.start), start, end))
            last = end
        return np.concatenate(pieces), timings, seconds

    def synthesize(self, text: str, voice: str, speed: float) -> Speech:
        samples, timings, seconds = self.synthesize_pcm(text, voice, speed)
        return Speech(encode_aac(samples), timings, seconds)
