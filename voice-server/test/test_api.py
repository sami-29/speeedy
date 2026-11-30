"""The HTTP contract, served by a FastAPI test client around the same handler Modal runs."""

import json
import logging

import pytest
from conftest import FakeModel
from fastapi import Body, FastAPI
from fastapi.testclient import TestClient
from loguru import logger as loguru_logger

from speeedy_voice.api import handle
from speeedy_voice.synth import Synthesizer
from speeedy_voice.voices import VOICES
from speeedy_voice.words import tokenize

CANARY = "Zyxquilfrabbit"


class Broken(FakeModel):
    def run(self, phonemes, voice, speed):
        raise RuntimeError(f"could not say {CANARY} {phonemes}")


def client(model=None):
    synthesizer = Synthesizer(model or FakeModel())
    app = FastAPI()

    @app.post("/")
    def speak(payload: dict = Body(...)):
        return handle(payload, synthesizer)

    return TestClient(app)


def test_audio_in_the_body_and_word_timings_in_a_header():
    text = "Hello there, reader."
    response = client().post("/", json={"text": text, "voice": "af_heart", "speed": 1.0})
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mp4"
    assert response.content[4:8] == b"ftyp"
    timings = json.loads(response.headers["x-word-timings"])
    assert [t[0] for t in timings] == [w.start for w in tokenize(text)]
    assert all(len(t) == 3 and t[1] <= t[2] for t in timings)
    assert float(response.headers["x-audio-seconds"]) >= timings[-1][2]
    assert response.headers["cache-control"] == "no-store"


def test_speed_defaults_to_one():
    assert client().post("/", json={"text": "Hi.", "voice": "bf_emma"}).status_code == 200


def test_warm_up_answers_without_audio():
    model = FakeModel()
    response = client(model).post("/", json={"warm": True})
    assert response.status_code == 204
    assert response.content == b""
    assert model.calls == []


@pytest.mark.parametrize(
    ("payload", "error"),
    [
        ({}, "bad-request"),
        ({"text": 3, "voice": "af_heart"}, "bad-request"),
        ({"text": "Hi.", "voice": "af_heart", "speed": "fast"}, "bad-request"),
        ({"text": "Hi.", "voice": "af_heart", "speed": True}, "bad-request"),
        ({"text": "Hi.", "voice": "af_heart", "speed": 2}, "bad-request"),
        ({"text": "Hi.", "voice": "af_heart", "speed": 0.1}, "bad-request"),
        ({"text": "Hi.", "voice": "zf_xiaobei"}, "unknown-voice"),
        ({"text": "Hi.", "voice": "../af_heart"}, "unknown-voice"),
        ({"text": "a" * 501, "voice": "af_heart"}, "too-long"),
        ({"text": "😀" * 251, "voice": "af_heart"}, "too-long"),
        ({"text": "\ud800 hi", "voice": "af_heart"}, "bad-request"),
        ({"text": " ", "voice": "af_heart"}, "nothing-to-say"),
    ],
)
def test_refusals_carry_a_code_and_no_text(payload, error):
    response = handle(payload, Synthesizer(FakeModel()))
    assert response.status_code == 400
    assert json.loads(response.body) == {"error": error}


def test_not_a_json_object():
    assert handle(["Hi."], Synthesizer(FakeModel())).status_code == 400


def test_500_characters_is_accepted():
    text = ("word " * 100)[:500]
    assert client().post("/", json={"text": text, "voice": "af_heart"}).status_code == 200


def logs_of(capfd, caplog, run):
    seen: list[str] = []
    sink = loguru_logger.add(seen.append, level=0)
    try:
        with caplog.at_level(logging.DEBUG):
            result = run()
    finally:
        loguru_logger.remove(sink)
    out, err = capfd.readouterr()
    return result, "\n".join([*seen, caplog.text, out, err])


@pytest.mark.parametrize(
    "text",
    [f"{CANARY} went to 日本.", f"{CANARY} " + "9" * 40, f"{CANARY} " * 30],
)
def test_text_is_never_logged(capfd, caplog, text):
    payload = {"text": text, "voice": VOICES[0]}
    response, logs = logs_of(capfd, caplog, lambda: client().post("/", json=payload))
    assert response.status_code == 200
    assert CANARY.lower() not in logs.lower()
    assert "日本" not in logs


def test_a_failure_logs_its_type_but_not_the_text(capfd, caplog):
    payload = {"text": f"{CANARY} here.", "voice": "af_heart"}
    response, logs = logs_of(capfd, caplog, lambda: client(Broken()).post("/", json=payload))
    assert response.status_code == 500
    assert response.json() == {"error": "synthesis-failed"}
    assert "synthesis-failed type=RuntimeError" in logs
    assert CANARY.lower() not in logs.lower()
