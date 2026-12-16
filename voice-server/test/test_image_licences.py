"""ci:local's licence check: the Modal image's build steps, run in a local Linux container."""

import subprocess
from pathlib import Path

import pytest

from scripts.image_licences import Image, build_context, main

SERVER = Path(__file__).resolve().parents[1]
SKIPPED = "licence check skipped: no Docker\n"


class Docker:
    """Stands in for `subprocess.run`: a daemon of `os`, whose build ends with `status`."""

    def __init__(self, os="linux", status=0):
        self.os, self.status = os, status
        self.built: dict[str, str] = {}

    def __call__(self, command, **_):
        if command[1] == "version":
            return subprocess.CompletedProcess(command, 0 if self.os else 1, f"{self.os}\n")
        context = Path(command[-1])
        self.built = {
            p.relative_to(context).as_posix(): p.read_text(encoding="utf-8")
            for p in context.rglob("*")
            if p.is_file()
        }
        return subprocess.CompletedProcess(command, self.status)


def test_passes_with_one_line_when_docker_is_not_installed(monkeypatch, capsys, tmp_path):
    monkeypatch.setenv("PATH", str(tmp_path))

    assert main() == 0
    assert capsys.readouterr().out == SKIPPED


@pytest.mark.parametrize("os", ["", "windows"])
def test_skips_a_daemon_that_is_stopped_or_cannot_build_linux(os, capsys):
    docker = Docker(os=os)

    assert main(run=docker) == 0
    assert capsys.readouterr().out == SKIPPED
    assert docker.built == {}


def test_skips_a_daemon_that_does_not_answer(capsys):
    def hangs(command, **kwargs):
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])

    assert main(run=hangs) == 0
    assert capsys.readouterr().out == SKIPPED


@pytest.mark.parametrize("status", [0, 1])
def test_ends_as_the_image_build_ends(status):
    assert main(run=Docker(status=status)) == status


def test_builds_the_image_the_modal_app_defines_up_to_its_licence_check():
    docker = Docker()
    main(run=docker)

    steps = docker.built["Dockerfile"].splitlines()
    assert steps[0].startswith("FROM python:3.12.")
    assert steps[-1] == "RUN python -m speeedy_voice.licences /opt/ffmpeg"
    assert "RUN bash /build/build-ffmpeg.sh /opt/ffmpeg" in steps
    assert (
        "RUN /.uv/uv sync --project=/.uv --no-install-workspace --compile-bytecode "
        "--no-dev --no-binary-package av --frozen"
    ) in steps


def test_gives_the_build_the_files_the_image_takes_from_this_checkout():
    docker = Docker()
    main(run=docker)

    for path in ["pyproject.toml", "uv.lock", "scripts/build-ffmpeg.sh"]:
        assert docker.built[path] == (SERVER / path).read_text(encoding="utf-8")
    sources = {p.name for p in (SERVER / "speeedy_voice").glob("*.py")}
    assert sources == {
        name.removeprefix("speeedy_voice/")
        for name in docker.built
        if name.startswith("speeedy_voice/")
    }


def test_fails_on_an_image_step_it_cannot_reproduce():
    with pytest.raises(NotImplementedError, match="pip_install"):
        Image.debian_slim(python_version="3.12").pip_install("x264")


def test_fails_when_the_image_no_longer_runs_the_licence_check(tmp_path):
    image = Image.debian_slim(python_version="3.12").run_commands("true")

    with pytest.raises(ValueError, match="licence check"):
        build_context(image, tmp_path)
