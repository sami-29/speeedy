"""English G2P: misaki's pronunciations, gruut for unknown words, then spelling.

These load the pinned misaki lexicons and spaCy model (both packaged, no download).
"""

import re

import pytest
from conftest import VOCAB, fixture, g2p

from speeedy_voice.words import tokenize

CORPUS = fixture("corpus.json")
GOLDEN = fixture("golden-phonemes.json")
# A hyphenated or slashed run is several text words; the server reads each one on its own so
# that each gets a time, where misaki may read the whole run as one lexicon entry.
JOINED = re.compile(r"\w[-/:]\w")


def run(text, british=False):
    return g2p(british).phonemize(text, tokenize(text))


def spoken(result):
    return ["".join(t.phonemes for t in word) for word in result.words]


def joined(result):
    return "".join(t.phonemes + (" " if t.whitespace else "") for w in result.words for t in w)


def golden_cases():
    for accent in ("us", "gb"):
        for text, expected in zip(CORPUS, GOLDEN[accent], strict=True):
            if "❓" not in expected and not JOINED.search(text):
                yield pytest.param(accent, text, expected, id=f"{accent}-{CORPUS.index(text)}")


@pytest.mark.parametrize(("accent", "text", "expected"), list(golden_cases()))
def test_golden_phonemes(accent, text, expected):
    expected = "".join(c for c in expected if c in VOCAB).strip()
    assert joined(run(text, accent == "gb")) == expected


@pytest.mark.parametrize("text", CORPUS, ids=[str(i) for i in range(len(CORPUS))])
def test_every_text_word_is_spoken(text):
    result = run(text)
    assert len(result.words) == len(tokenize(text))
    silent = [w.text for w, ps in zip(tokenize(text), spoken(result), strict=True) if not ps]
    assert silent == []
    assert result.unaligned == 0


def test_misaki_leaves_an_unknown_word_without_sound():
    """The reason for the fallback: with none, misaki keeps the word but gives it no phonemes,
    so Kokoro would skip it."""
    from misaki import en

    ps, tokens = en.G2P(british=False, fallback=None, unk="❓")("The flumph sat.", preprocess=False)
    assert [t.phonemes for t in tokens if t.text == "flumph"] == [None]
    assert "❓" in ps and "❓" not in VOCAB


def test_unknown_words_go_through_gruut():
    words = spoken(run("The zorbtastic flumph sat."))
    assert words[1] and words[2]
    assert g2p().oov("flumph") == "flˈʌmf"


def test_gruut_phonemes_are_written_in_kokoros_symbols():
    from gruut import sentences

    got = g2p().oov("flowboy")
    raw = "".join(p for s in sentences("flowboy", lang="en-us") for w in s for p in w.phonemes)
    assert "oʊ" in raw and "O" in got and "oʊ" not in got
    assert all(c in VOCAB for c in got)


def test_accents_are_dropped_before_gruut_which_would_skip_the_letter():
    assert g2p().oov("flumphé") == g2p().oov("flumphe")


def test_a_word_gruut_cannot_sound_is_spelled():
    # gruut reads "pdf" as three bare consonants; the letters are read instead.
    assert g2p().oov("pdf") == "pˌidˌiˈɛf"
    assert g2p().oov("日本") == ""


def test_unknown_part_of_a_group_keeps_the_known_part():
    (word,) = spoken(run("5km"))
    assert word.startswith("fˈIv")
    assert len(word) > len("fˈIv")


def test_numbers_stay_one_word():
    result = run("In 1616 he left.")
    words = result.words
    assert len(words) == 4
    assert len(words[1]) == 2  # "sixteen sixteen", both timed as "1616"


def test_a_hyphenated_run_times_each_word():
    text = "It is state-of-the-art now."
    assert len(tokenize(text)) == 7
    assert all(spoken(run(text)))


def test_link_syntax_is_read_not_rewritten():
    # misaki's default preprocessing reads "[x](y)" as an annotation and drops text.
    assert all(spoken(run("See [the docs](page) now.")))


def test_odd_whitespace_changes_nothing():
    assert joined(run("  Two\n\n  cats\tsat.  ")) == joined(run("Two cats sat."))


@pytest.mark.parametrize(
    "text",
    ["9" * 480, "Call 123456789012345678901234567890 now.", "1,000,000,000,000,000,000,000 stars"],
)
def test_very_long_numbers_are_read_digit_by_digit(text):
    result = run(text)
    assert all(spoken(result))


def test_only_vocabulary_symbols_come_out():
    result = run("Ω is the 日本 word for ❓ — isn't it? https://a.example/b_c")
    assert all(c in VOCAB for c in joined(result))


def test_misaki_prints_nothing_about_a_number_it_cannot_read(capfd):
    # misaki prints the word itself there, and the server's output is kept as its logs.
    # Dots with no digits take that branch.
    assert g2p()._misaki.lexicon.get_number("..", None, True, "") == (None, None)
    assert capfd.readouterr() == ("", "")
