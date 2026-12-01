"""Pre-generate AAC audio and Word Timings for a multi-sentence sample document.

CLI usage (called by app/scripts/generate-sample-audio.ts):
    python -m speeedy_voice.sample_audio [--kokoro-dir DIR] [--fake]
Reads JSON on stdin:
    {"voice": "af_heart", "speed": 1.0, "audioOut": "path/to/file.m4a",
     "sentences": [{"text": "...", "blockBreakAfter": false}, ...]}
Writes JSON on stdout:
    {"seconds": 42.123, "sentences": [{"text": "...", "start": 0.0, "end": 1.5,
     "words": [[0, 0.0, 0.5], ...]}]}
"""

import argparse
import json
import sys
from pathlib import Path
from typing import NamedTuple

import numpy as np

from speeedy_voice.assets import DEFAULT_DIR
from speeedy_voice.audio import SAMPLE_RATE, encode_aac
from speeedy_voice.voices import VOICES

SENTENCE_PAUSE_S = 0.2
BLOCK_PAUSE_S = 0.35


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
    """Synthesize every sentence in order and encode them into one AAC-LC MP4 file."""
    if voice not in VOICES:
        raise ValueError(f"unknown voice: {voice}")
    if not sentences:
        raise ValueError("sentences must not be empty")

    pieces: list[np.ndarray] = []
    timed_sentences: list[dict] = []
    done = 0

    for index, item in enumerate(sentences):
        pcm, words, _ = synthesizer.synthesize_pcm(item.text, voice, float(speed))
        start = round(done / SAMPLE_RATE, 3)
        pieces.append(pcm)
        done += len(pcm)
        end = round(done / SAMPLE_RATE, 3)
        timed_sentences.append(
            {
                "text": item.text,
                "start": start,
                "end": end,
                "words": [list(word) for word in words],
            }
        )
        if index < len(sentences) - 1:
            pause_s = BLOCK_PAUSE_S if item.block_break_after else SENTENCE_PAUSE_S
            silence = np.zeros(int(round(pause_s * SAMPLE_RATE)), dtype=np.float32)
            pieces.append(silence)
            done += len(silence)

    seconds = round(done / SAMPLE_RATE, 3)
    return DocumentSpeech(encode_aac(np.concatenate(pieces)), seconds, timed_sentences)


class _ToneModel:
    """Deterministic offline stand-in for testing without Kokoro weights."""

    def __init__(self, vocab: dict[str, int]):
        self.vocab = vocab

    def run(self, phonemes: str, voice: str, speed: float):
        durations = [3] * (len(phonemes) + 2)
        t = np.arange(sum(durations) * 600) / SAMPLE_RATE
        return (0.15 * np.sin(2 * np.pi * 220 * t)).astype(np.float32), durations


def _build_synthesizer(kokoro_dir: Path, fake: bool):
    from speeedy_voice.synth import Synthesizer

    if fake:
        vocab_path = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "vocab.json"
        vocab = json.loads(vocab_path.read_text(encoding="utf-8"))
        return Synthesizer(_ToneModel(vocab))
    from speeedy_voice.model import KokoroModel

    return Synthesizer(KokoroModel(kokoro_dir))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Synthesize sample document audio.")
    parser.add_argument("--kokoro-dir", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--fake", action="store_true")
    args = parser.parse_args(argv)

    payload = json.loads(sys.stdin.read())
    voice = payload["voice"]
    speed = float(payload.get("speed", 1.0))
    audio_out = Path(payload["audioOut"])
    sentences = [
        SentenceInput(
            text=entry["text"],
            block_break_after=bool(entry.get("blockBreakAfter", False)),
        )
        for entry in payload["sentences"]
    ]

    synthesizer = _build_synthesizer(args.kokoro_dir, fake=args.fake)
    result = synthesize_document(synthesizer, sentences, voice=voice, speed=speed)
    audio_out.parent.mkdir(parents=True, exist_ok=True)
    audio_out.write_bytes(result.audio)

    sys.stdout.write(
        json.dumps(
            {"seconds": result.seconds, "sentences": result.sentences},
            separators=(",", ":"),
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
