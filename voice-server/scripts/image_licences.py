"""Runs the Modal image's GPL licence check in a local Linux container, for `pnpm ci:local`.

The build steps come from app.py itself: it is run with a stand-in for `modal.Image` that
turns each step into the Dockerfile line Modal would build (modal/_image.py), up to the
licence check. Docker caches the layers, so only the first run builds FFmpeg and PyAV.
Without Docker it says so and passes; building the image on Modal checks again.
"""

import importlib.util
import json
import runpy
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import MagicMock, patch

SERVER = Path(__file__).resolve().parents[1]
CHECK = "speeedy_voice.licences"
TAG = "speeedy-voice-licences"
# Found here, while `modal` is still the real one.
BASE_IMAGES = Path(importlib.util.find_spec("modal").origin).parent / "builder/base-images.json"


def _base_image(series: str) -> str:
    """The Docker Hub image behind `debian_slim`, on the pinned modal's newest builder."""
    images = json.loads(BASE_IMAGES.read_text(encoding="utf-8"))
    builder = max(v for v in images["debian"] if v != "PREVIEW")
    python = next(v for v in images["python"][builder] if v.startswith(f"{series}."))
    return f"python:{python}-slim-{images['debian'][builder]}"


class Image:
    """The `modal.Image` steps app.py uses. Each gives the lines and files of its build."""

    def __init__(self, python_version: str):
        self.lines = [f"FROM {_base_image(python_version)}"]
        # Path in the build context, which mirrors voice-server/.
        self.files: dict[str, Path] = {}

    @classmethod
    def debian_slim(cls, python_version: str) -> "Image":
        return cls(python_version).apt_install("gcc", "gfortran", "build-essential")

    def __getattr__(self, step: str):
        raise NotImplementedError(f"app.py uses Image.{step}: teach {Path(__file__).name} it")

    def _add(self, *lines: str) -> "Image":
        self.lines += lines
        return self

    def _copy(self, local: str | Path, remote: str) -> "Image":
        path = Path(local).relative_to(SERVER).as_posix()
        self.files[path] = Path(local)
        return self._add(f"COPY {path} {remote}")

    def apt_install(self, *packages: str) -> "Image":
        return self._add(f"RUN apt-get update && apt-get install -y {shlex.join(packages)}")

    def add_local_file(self, local_path: str, remote_path: str, *, copy: bool) -> "Image":
        return self._copy(local_path, remote_path)

    def run_commands(self, *commands: str) -> "Image":
        return self._add(*(f"RUN {command}" for command in commands))

    def env(self, variables: dict[str, str]) -> "Image":
        return self._add(*(f"ENV {key}={shlex.quote(value)}" for key, value in variables.items()))

    def workdir(self, path: str) -> "Image":
        return self._add(f"WORKDIR {path}")

    def uv_sync(
        self, uv_project_dir: str, *, frozen: bool, extra_options: str, uv_version: str
    ) -> "Image":
        self._add(f"COPY --from=ghcr.io/astral-sh/uv:{uv_version} /uv /.uv/uv")
        for name in ("pyproject.toml", "uv.lock"):
            self._copy(Path(uv_project_dir) / name, f"/.uv/{name}")
        options = f"{extra_options} --frozen" if frozen else extra_options
        return self._add(
            f"RUN /.uv/uv sync --project=/.uv --no-install-workspace --compile-bytecode {options}",
            "ENV PATH=/.uv/.venv/bin:$PATH",
        )

    def add_local_python_source(self, *modules: str, copy: bool) -> "Image":
        for module in modules:
            for source in sorted((SERVER / module).rglob("*.py")):
                self.files[source.relative_to(SERVER).as_posix()] = source
            self._add(f"COPY {module} /root/{module}")
        return self


def modal_image() -> Image:
    """app.py's `image`, built out of the class above."""
    modal = MagicMock()
    modal.Image = Image
    with patch.dict(sys.modules, {"modal": modal}):
        return runpy.run_path(str(SERVER / "app.py"))["image"]


def build_context(image: Image, directory: Path) -> None:
    """Writes the Dockerfile, which ends at the licence check, and the files it copies."""
    checks = [n for n, line in enumerate(image.lines) if line.startswith("RUN ") and CHECK in line]
    if not checks:
        raise ValueError("app.py's image no longer runs the licence check")
    dockerfile = "\n".join(image.lines[: checks[0] + 1]) + "\n"
    (directory / "Dockerfile").write_text(dockerfile, encoding="utf-8", newline="\n")
    for path, source in image.files.items():
        (directory / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, directory / path)


def _has_docker(run) -> bool:
    """True when a daemon that builds Linux images answers."""
    command = ["docker", "version", "--format", "{{.Server.Os}}"]
    try:
        answer = run(command, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return answer.returncode == 0 and answer.stdout.strip() == "linux"


def main(run=subprocess.run) -> int:
    if not _has_docker(run):
        print("licence check skipped: no Docker")
        return 0
    with tempfile.TemporaryDirectory() as directory:
        build_context(modal_image(), Path(directory))
        # Modal's images are x86_64, and uv.lock resolves no other Linux.
        command = ["docker", "build", "--platform", "linux/amd64", "-t", TAG, directory]
        status = run(command).returncode
    if status == 0:
        print("licence check passed in the image's container")
    return status


if __name__ == "__main__":
    sys.exit(main())
