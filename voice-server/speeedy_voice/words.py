"""The text words that get a Word Timing: the Reading Engine's words.

A port of `tokenize` in packages/engine/src/tokenizer.ts. The app places each word by its
offset in the sentence, so the server has to split the sentence the same way. The engine
splits words with `Intl.Segmenter`; here the `regex` module's Unicode default word
boundaries do it. test/fixtures/engine-words.json (written by the engine itself) holds the
two together. They can differ inside scripts ICU splits with a dictionary, such as Japanese.
"""

from typing import NamedTuple

import regex

# JavaScript's `\s`. Python's differs (it counts U+001C and not U+FEFF).
_SPACE = r"\t\n\x0b\x0c\r \xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_RUN = regex.compile(f"[^{_SPACE}]+")
_STARTS_WITH_SPACE = regex.compile(f"^[{_SPACE}]")
_ENDS_WITH_SPACE = regex.compile(rf"[{_SPACE}]\Z")
_BOUNDARY = regex.compile(r"\b", regex.WORD | regex.V1)
_WORD_LIKE = regex.compile(r"[\p{L}\p{N}]")
_OPENERS = frozenset("([{“„«‹‘¿¡")


class Word(NamedTuple):
    """A word and its attached punctuation; `start` and `end` are indices into the text."""

    text: str
    start: int
    end: int


class _Piece(NamedTuple):
    text: str
    start: int


def utf16_offset(text: str, index: int) -> int:
    """The same position as JavaScript counts it, in UTF-16 code units."""
    return index + sum(1 for c in text[:index] if ord(c) > 0xFFFF)


def _runs(text: str, offset: int) -> list[_Piece]:
    return [_Piece(m.group(), offset + m.start()) for m in _RUN.finditer(text)]


def _split_gap(text: str, offset: int) -> tuple[list[_Piece], list[_Piece]]:
    """Which punctuation between two words trails the first and which leads the second."""
    runs = _runs(text, offset)
    if not runs:
        return [], []
    starts_with_space = bool(_STARTS_WITH_SPACE.search(text))
    ends_with_space = bool(_ENDS_WITH_SPACE.search(text))
    if not starts_with_space and not ends_with_space and len(runs) == 1:
        # A run touching both words splits after the last opening mark.
        run = runs[0]
        split = len(run.text)
        while split > 0 and run.text[split - 1] in _OPENERS:
            split -= 1
        trailing, leading = run.text[:split], run.text[split:]
        return (
            [_Piece(trailing, run.start)] if trailing else [],
            [_Piece(leading, run.start + split)] if leading else [],
        )
    trailing_runs: list[_Piece] = []
    leading_runs: list[_Piece] = []
    for i, run in enumerate(runs):
        touches_before = i == 0 and not starts_with_space
        touches_after = i == len(runs) - 1 and not ends_with_space
        (leading_runs if touches_after and not touches_before else trailing_runs).append(run)
    return trailing_runs, leading_runs


def _word_spans(text: str) -> list[tuple[int, int]]:
    cuts = sorted({0, len(text), *(m.start() for m in _BOUNDARY.finditer(text))})
    return [(a, b) for a, b in zip(cuts, cuts[1:], strict=False) if _WORD_LIKE.search(text, a, b)]


def tokenize(text: str) -> list[Word]:
    spans = _word_spans(text)
    if not spans:
        return []
    leads: list[list[_Piece]] = [[] for _ in spans]
    trails: list[list[_Piece]] = [[] for _ in spans]
    leads[0] = _runs(text[: spans[0][0]], 0)
    for i in range(len(spans) - 1):
        a, b = spans[i][1], spans[i + 1][0]
        trails[i], leads[i + 1] = _split_gap(text[a:b], a)
    trails[-1] = _runs(text[spans[-1][1] :], spans[-1][1])

    words = []
    for (a, b), lead, trail in zip(spans, leads, trails, strict=True):
        words.append(
            Word(
                "".join(p.text for p in lead) + text[a:b] + "".join(p.text for p in trail),
                lead[0].start if lead else a,
                trail[-1].start + len(trail[-1].text) if trail else b,
            )
        )
    return words
