"""Write misaki's own phonemes for the test corpus (US and British), as the golden values.

This calls the pinned misaki directly, with no fallback, so it shares no code with
speeedy_voice.g2p. A sentence with a word misaki does not know keeps the unknown mark; the
tests skip those. Run with: uv run python scripts/golden_phonemes.py
"""

import json
from pathlib import Path

from misaki import en

FIXTURES = Path(__file__).resolve().parent.parent / "test" / "fixtures"


def main() -> None:
    corpus = json.loads((FIXTURES / "corpus.json").read_text(encoding="utf-8"))
    out = {}
    for accent, british in (("us", False), ("gb", True)):
        g2p = en.G2P(trf=False, british=british, fallback=None, unk="❓")
        out[accent] = [g2p(text, preprocess=False)[0].strip() for text in corpus]
    (FIXTURES / "golden-phonemes.json").write_text(
        json.dumps(out, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8", newline="\n"
    )


if __name__ == "__main__":
    main()
