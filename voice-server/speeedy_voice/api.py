"""The HTTP contract (see ../README.md), as one function over a Synthesizer.

The sentence is never logged: a failure logs the exception's type and where it was raised,
never its message, which can quote the input.
"""

import json
import logging
import traceback
from pathlib import Path

from fastapi import Response

from speeedy_voice.synth import NothingToSay
from speeedy_voice.voices import VOICES

# Counted the way JavaScript counts a string, in UTF-16 code units.
MAX_CHARS = 500
MIN_SPEED, MAX_SPEED = 0.5, 1.5

logger = logging.getLogger("speeedy_voice")


def _refuse(error: str, status: int = 400) -> Response:
    return Response(json.dumps({"error": error}), status, media_type="application/json")


def handle(payload, synthesizer) -> Response:
    if not isinstance(payload, dict):
        return _refuse("bad-request")
    try:
        if payload.get("warm") is True:
            synthesizer.warm()
            return Response(status_code=204)

        text, voice, speed = payload.get("text"), payload.get("voice"), payload.get("speed", 1)
        if not isinstance(text, str) or not isinstance(voice, str):
            return _refuse("bad-request")
        if type(speed) not in (int, float) or not MIN_SPEED <= speed <= MAX_SPEED:
            return _refuse("bad-request")
        try:
            length = len(text.encode("utf-16-le")) // 2
        except UnicodeEncodeError:  # a lone surrogate
            return _refuse("bad-request")
        if length > MAX_CHARS:
            return _refuse("too-long")
        if voice not in VOICES:
            return _refuse("unknown-voice")

        speech = synthesizer.synthesize(text, voice, float(speed))
    except NothingToSay:
        return _refuse("nothing-to-say")
    except Exception as error:
        where = " ".join(
            f"{Path(frame.filename).name}:{frame.lineno}"
            for frame in traceback.extract_tb(error.__traceback__)
        )
        logger.error("synthesis-failed type=%s at=%s", type(error).__name__, where)
        return _refuse("synthesis-failed", 500)

    return Response(
        speech.audio,
        media_type="audio/mp4",
        headers={
            "X-Word-Timings": json.dumps(speech.words, separators=(",", ":")),
            "X-Audio-Seconds": f"{speech.seconds:.3f}",
            "Cache-Control": "no-store",
        },
    )
