"""The server's text words are the Reading Engine's words (fixture written by the engine)."""

import pytest
from conftest import fixture

from speeedy_voice.words import tokenize, utf16_offset

CASES = fixture("engine-words.json")


def u16(text: str, index: int) -> int:
    return len(text[:index].encode("utf-16-le")) // 2


@pytest.mark.parametrize("case", CASES, ids=[str(i) for i in range(len(CASES))])
def test_matches_the_engine(case):
    text = case["text"]
    got = [[w.text, u16(text, w.start), u16(text, w.end)] for w in tokenize(text)]
    assert got == case["words"]


def test_utf16_offsets_count_astral_characters_twice():
    text = "😀 hi"
    assert utf16_offset(text, 0) == 0
    assert utf16_offset(text, text.index("hi")) == 3
