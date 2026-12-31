"""The Modal app definition. Importing it needs the `modal` client, not an account.

`modal` is recorded rather than run, so the arguments the first deploy will send can be read.
`test_the_real_sdk_accepts_the_definition` imports it against the real SDK too.
"""

import importlib
import subprocess
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def recorded(monkeypatch):
    calls: dict[str, list] = {"cls": [], "fastapi_endpoint": [], "image": []}

    class Image:
        def __getattr__(self, name):
            def step(*args, **kwargs):
                calls["image"].append((name, args, kwargs))
                return self

            return step

    class App:
        def __init__(self, name):
            calls["app"] = name

        def cls(self, **kwargs):
            calls["cls"].append(kwargs)
            return lambda c: c

    def fastapi_endpoint(**kwargs):
        calls["fastapi_endpoint"].append(kwargs)
        return lambda f: f

    fake = MagicMock()
    fake.App = App
    fake.Image = Image()
    fake.fastapi_endpoint = fastapi_endpoint
    fake.enter = lambda **kwargs: lambda f: f
    monkeypatch.setitem(sys.modules, "modal", fake)
    monkeypatch.syspath_prepend(str(ROOT))
    monkeypatch.delitem(sys.modules, "app", raising=False)
    calls["module"] = importlib.import_module("app")
    yield calls
    sys.modules.pop("app", None)


def test_the_first_deploy_is_in_the_eu(recorded):
    ((options),) = recorded["cls"]
    assert options["region"] == "eu"
    assert options["routing_region"] == "eu-west"
    assert options["scaledown_window"] == 120
    assert "min_containers" not in options


def test_modal_stops_when_the_worker_stops_waiting(recorded):
    # worker/src/voice.ts gives up on a sentence after 20 s (MODAL_TIMEOUT_MS); work past that
    # is paid for and thrown away. Startup has its own limit, so a cold start is never cut off
    # by the sentence's (without it the SDK uses `timeout` for startup too).
    ((options),) = recorded["cls"]
    assert options["timeout"] == 20
    assert options["startup_timeout"] == 120
    worker = (ROOT.parent / "worker" / "src" / "voice.ts").read_text(encoding="utf-8")
    assert "const MODAL_TIMEOUT_MS = 20_000;" in worker


def test_containers_are_capped(recorded):
    ((options),) = recorded["cls"]
    assert options["max_containers"] == 10


def test_one_post_endpoint_behind_proxy_auth(recorded):
    assert recorded["fastapi_endpoint"] == [{"method": "POST", "requires_proxy_auth": True}]


def test_the_image_is_built_from_the_lock_without_the_gpl_wheel(recorded):
    steps = recorded["image"]
    (sync,) = [kwargs for name, _, kwargs in steps if name == "uv_sync"]
    assert sync["frozen"] is True
    assert "--no-dev" in sync["extra_options"]
    assert "--no-binary-package av" in sync["extra_options"]
    commands = " ".join(str(a) for name, args, _ in steps if name == "run_commands" for a in args)
    assert "build-ffmpeg.sh" in commands
    assert "speeedy_voice.licences" in commands
    names = [name for name, _, _ in steps]
    assert "pip_install" not in names


def test_the_build_runs_our_modules_from_where_they_were_copied(recorded):
    # Modal copies them to /root, and a build step starts in / with no PYTHONPATH.
    steps = recorded["image"]
    module_runs = [
        i
        for i, (name, args, _) in enumerate(steps)
        if name == "run_commands" and any("python -m speeedy_voice." in a for a in args)
    ]
    assert module_runs
    workdirs = [(i, args) for i, (name, args, _) in enumerate(steps) if name == "workdir"]
    assert [args for i, args in workdirs if i < module_runs[0]] == [("/root",)]


def test_the_real_sdk_accepts_the_definition():
    done = subprocess.run(
        [sys.executable, "-c", "import app; assert app.app.name == 'speeedy-voice'"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr
