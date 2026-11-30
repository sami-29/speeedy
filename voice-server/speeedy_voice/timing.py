from typing import NamedTuple


class PhonemeToken(NamedTuple):
    phonemes: str
    whitespace: bool


def join_timestamps(tokens, durations) -> list[tuple[float, float]]:
    raise NotImplementedError
