"""Pre-generate AAC audio and Word Timings for a multi-sentence sample document."""

from typing import NamedTuple


class SentenceInput(NamedTuple):
    text: str
    block_break_after: bool = False


class DocumentSpeech(NamedTuple):
    audio: bytes
    seconds: float
    sentences: list[dict]


def synthesize_document(
    synthesizer,
    sentences: list[SentenceInput],
    voice: str,
    speed: float = 1.0,
) -> DocumentSpeech:
    raise NotImplementedError
