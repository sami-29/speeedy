from typing import NamedTuple


class Word(NamedTuple):
    text: str
    start: int
    end: int


def tokenize(text: str) -> list[Word]:
    raise NotImplementedError


def utf16_offset(text: str, index: int) -> int:
    raise NotImplementedError
