"""Word times from the model's own durations.

A port of `KPipeline.join_timestamps` from Kokoro (hexgrad/kokoro, Apache-2.0), the same
arithmetic as packages/kokoro/src/timing.ts and held to the same golden values. See
NOTICE.md.
"""

from collections.abc import Sequence
from typing import NamedTuple


class PhonemeToken(NamedTuple):
    phonemes: str
    whitespace: bool


def join_timestamps(
    tokens: Sequence[PhonemeToken], durations: Sequence[int]
) -> list[tuple[float, float]]:
    """Start and end in seconds for each token. `durations` holds one frame count per input
    id, the two pads included; a frame is 600 samples at 24 kHz, counted in half-frames so a
    space can be split between its neighbours. A token past the durations gets an empty span
    at the last end, so there is always one span per token.
    """
    spans: list[tuple[float, float]] = []
    first = durations[0] if durations else 0
    left = right = 2 * max(0, first - 3)
    last = left / 80
    i = 1
    done = len(durations) < 3
    for token in tokens:
        j = i + len(token.phonemes)
        if done or i >= len(durations) - 1 or j >= len(durations):
            done = True
            spans.append((last, last))
            continue
        start = left / 80
        space = durations[j] if token.whitespace else 0
        left = right + 2 * sum(durations[i:j]) + space
        last = left / 80
        spans.append((start, last))
        right = left + space
        i = j + (1 if token.whitespace else 0)
    return spans
