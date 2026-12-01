"""join_timestamps against the golden values the on-device port is held to."""

import json
from pathlib import Path

import pytest

from speeedy_voice.timing import PhonemeToken, join_timestamps

GOLDEN = json.loads(
    (
        Path(__file__).resolve().parents[2] / "packages/kokoro/test/fixtures/join-timestamps.json"
    ).read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", GOLDEN, ids=[str(i) for i in range(len(GOLDEN))])
def test_golden(case):
    tokens = [PhonemeToken(t["phonemes"], t["whitespace"]) for t in case["tokens"]]
    spans = join_timestamps(tokens, case["durations"])
    assert [{"start": a, "end": b} for a, b in spans] == case["expected"]


def test_one_span_per_token_even_past_the_durations():
    tokens = [PhonemeToken("abc", True), PhonemeToken("def", False)]
    spans = join_timestamps(tokens, [3, 3, 3, 3, 3, 3])
    assert len(spans) == 2
    assert spans[1][0] == spans[1][1]
