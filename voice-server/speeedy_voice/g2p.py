"""English text to Kokoro phonemes, grouped by text word, with no eSpeak.

misaki (hexgrad/misaki 0.9.4, Apache-2.0) does the pronouncing. A word it does not know
goes through gruut-en, and then is spelled letter by letter.

`G2P._resolve` follows the second half of misaki's `en.G2P.__call__` (see NOTICE.md) and
differs from it in three ways:
- it stops before misaki merges a group of unspaced tokens into one, so that each text word
  keeps its own phonemes;
- a lexicon entry is never looked up across two text words ("state-of-the-art" is four);
- the fallback covers only the part misaki could not read ("5km" keeps misaki's "five").
"""

import logging
import unicodedata
from bisect import bisect_right
from dataclasses import replace
from typing import NamedTuple

import regex
from gruut import sentences
from misaki import en

from speeedy_voice.timing import PhonemeToken
from speeedy_voice.words import Word

# gruut logs the words it is given.
logging.getLogger("gruut").setLevel(logging.CRITICAL + 1)
# misaki prints a number it cannot read, and what the server prints is kept as its logs.
en.print = lambda *args, **kwargs: None

# num2words cannot say a number with hundreds of digits, and nobody wants to hear one: a
# longer run of digits than this is read digit by digit.
MAX_NUMBER_DIGITS = 15
_NUMBER = regex.compile(r"[0-9](?:,?[0-9])*")
_DIGIT_NAMES = ("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")
_STRESS = "ˈˌ"
# gruut's en-us IPA to the symbols misaki (and so Kokoro) uses.
_GRUUT_US = {
    "eɪ": "A", "aɪ": "I", "oʊ": "O", "aʊ": "W", "ɔɪ": "Y",
    "t͡ʃ": "ʧ", "d͡ʒ": "ʤ", "ɚ": "əɹ",
}  # fmt: skip
_GRUUT_GB = {**_GRUUT_US, "oʊ": "Q", "ɚ": "ə"}
_GRUUT_VOWELS = frozenset("ɑ æ ɛ ɪ ɔ ʊ ʌ i u ə ɚ eɪ aɪ oʊ ɔɪ aʊ".split())


class Phonemized(NamedTuple):
    words: list[list[PhonemeToken]]
    """One list per text word, in order. Empty for a word that gets no sound."""
    unaligned: int
    """Tokens misaki made that could not be found in the text again."""


def _normalize(text: str) -> tuple[str, list[int]]:
    """Single spaces, and long numbers pulled apart into digits. The second value gives the
    index in `text` of each character of the first."""
    chars: list[str] = []
    origin: list[int] = []
    for i, c in enumerate(text):
        if c.isspace() or c == "\ufeff":
            if chars and chars[-1] != " ":
                chars.append(" ")
                origin.append(i)
        else:
            chars.append(c)
            origin.append(i)
    if chars and chars[-1] == " ":
        chars.pop()
        origin.pop()
    joined = "".join(chars)

    out: list[str] = []
    out_origin: list[int] = []
    done = 0
    for match in _NUMBER.finditer(joined):
        digits = [i for i in range(*match.span()) if joined[i] != ","]
        if len(digits) <= MAX_NUMBER_DIGITS:
            continue
        out.extend(joined[done : match.start()])
        out_origin.extend(origin[done : match.start()])
        for n, i in enumerate(digits):
            if n:
                out.append(" ")
                out_origin.append(origin[i])
            out.append(joined[i])
            out_origin.append(origin[i])
        done = match.end()
    out.extend(joined[done:])
    out_origin.extend(origin[done:])
    return "".join(out), out_origin


def _has_sound(text: str) -> bool:
    return any(c.isalnum() for c in text)


class G2P:
    def __init__(self, vocab, british: bool = False):
        self._vocab = vocab
        self._british = british
        # fallback=None: misaki's own fallbacks are eSpeak and a model of unstated licence.
        self._misaki = en.G2P(trf=False, british=british, fallback=None, unk="")
        self._digits = [self._misaki(name, preprocess=False)[0] for name in _DIGIT_NAMES]

    def oov(self, word: str) -> str:
        """Phonemes for a word misaki does not know; "" if it cannot be sounded at all."""
        # gruut leaves out a letter it does not know, accented ones included.
        plain = "".join(
            c for c in unicodedata.normalize("NFD", word) if not unicodedata.combining(c)
        )
        said = []
        for part in regex.findall(r"[0-9]+|[^0-9]+", plain):
            if part[0] in "0123456789":
                said.extend(self._digits[int(d)] for d in part)
            elif _has_sound(part):
                said.append(self._gruut(part) or self._spell(part))
        return " ".join(p for p in said if p)

    def _gruut(self, word: str) -> str:
        table = _GRUUT_GB if self._british else _GRUUT_US
        spoken = []
        voiced = False
        for sentence in sentences(word, lang="en-us", espeak=False):
            for found in sentence:
                out = ""
                for phoneme in found.phonemes or []:
                    stress = phoneme[0] if phoneme[0] in _STRESS else ""
                    sound = phoneme[len(stress) :]
                    voiced = voiced or sound in _GRUUT_VOWELS
                    if stress and sound == "ɚ":
                        out += stress + ("ɜː" if self._british else "ɜɹ")
                    else:
                        out += stress + table.get(sound, sound)
                out = "".join(c for c in out if c in self._vocab)
                if out:
                    spoken.append(out)
        # No vowel means gruut read an acronym as bare consonants: spell it instead.
        return " ".join(spoken) if voiced else ""

    def _spell(self, word: str) -> str:
        lexicon = self._misaki.lexicon
        whole = lexicon.get_NNP(word)[0]
        if whole is not None:
            return whole
        letters = (lexicon.get_NNP(c)[0] for c in word if c.isalpha() and c.isascii())
        return " ".join(p for p in letters if p)

    def phonemize(self, text: str, words: list[Word]) -> Phonemized:
        norm, origin = _normalize(text)
        if not norm or not words:
            return Phonemized([[] for _ in words], 0)
        misaki = self._misaki
        tokens = misaki.fold_left(misaki.tokenize(norm, [], {}))
        groups = en.G2P.retokenize(tokens)

        # The text word each token belongs to.
        starts = [w.start for w in words]
        owner: dict[int, int] = {}
        unaligned = 0
        at = 0
        for group in groups:
            for token in group if isinstance(group, list) else [group]:
                found = norm.find(token.text, at)
                if found < 0:
                    unaligned += 1
                    found = min(at, len(norm) - 1)
                else:
                    at = found + len(token.text)
                source = origin[min(found, len(origin) - 1)]
                owner[id(token)] = max(bisect_right(starts, source) - 1, 0)

        self._resolve(groups, owner)
        return Phonemized(self._group(groups, owner, len(words)), unaligned)

    def _resolve(self, groups, owner: dict[int, int]) -> None:
        """Give every token its phonemes, right to left so each knows what follows it."""
        misaki = self._misaki
        context = en.TokenContext()
        for group in reversed(groups):
            if not isinstance(group, list):
                if group.phonemes is None:
                    group.phonemes = misaki.lexicon(replace(group, _=group._), context)[0]
                if group.phonemes is None:
                    group.phonemes = self.oov(group.text)
                context = misaki.token_context(context, group.phonemes, group)
                continue
            left, right = 0, len(group)
            while left < right:
                span = group[left:right]
                merged = None
                if all(t._.alias is None and t.phonemes is None for t in span) and (
                    len({owner[id(t)] for t in span}) == 1
                ):
                    merged = en.merge_tokens(span)
                phonemes = None if merged is None else misaki.lexicon(merged, context)[0]
                if phonemes is not None:
                    group[left].phonemes = phonemes
                    for token in group[left + 1 : right]:
                        token.phonemes = ""
                    context = misaki.token_context(context, phonemes, merged)
                    right, left = left, 0
                elif left + 1 < right:
                    left += 1
                else:
                    right -= 1
                    token = group[right]
                    if token.phonemes is None:
                        if all(c in en.SUBTOKEN_JUNKS for c in token.text):
                            token.phonemes = ""
                        elif _has_sound(token.text):
                            token.phonemes = self.oov(token.text)
                            context = misaki.token_context(context, token.phonemes, token)
                    left = 0
            misaki.resolve_tokens(group)

    def _group(self, groups, owner: dict[int, int], count: int) -> list[list[PhonemeToken]]:
        """The model's input, one token per run of phonemes, filed under its text word."""
        out: list[tuple[str, bool, int]] = []
        emitted = ""
        for group in groups:
            for i, token in enumerate(group if isinstance(group, list) else [group]):
                # misaki writes American flaps and glottal stops this way for Kokoro.
                pieces = (token.phonemes or "").replace("ɾ", "T").replace("ʔ", "t").split(" ")
                # A space misaki puts inside a group, between a number and a letter, say.
                if i and token._.prespace and "".join(pieces) and emitted[-1:] not in ("", " "):
                    out[-1] = (out[-1][0], True, out[-1][2])
                    emitted += " "
                for k, piece in enumerate(pieces):
                    phonemes = "".join(c for c in piece if c in self._vocab and c != " ")
                    wants_space = k < len(pieces) - 1 or bool(token.whitespace)
                    emitted += phonemes
                    space = wants_space and emitted[-1:] not in ("", " ")
                    if space:
                        emitted += " "
                    if phonemes or space:
                        out.append((phonemes, space, owner[id(token)]))
        # The model's input ends at the last sound, with no space after it.
        while out and not out[-1][0]:
            out.pop()
        if out:
            out[-1] = (out[-1][0], False, out[-1][2])
        words: list[list[PhonemeToken]] = [[] for _ in range(count)]
        for phonemes, space, word in out:
            words[word].append(PhonemeToken(phonemes, space))
        return words
