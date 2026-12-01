"""Kokoro's model, without the rest of the `kokoro` package.

`import kokoro` runs its `__init__`, which imports `KPipeline`, which imports eSpeak through
`misaki.espeak`. Only `kokoro.model` and what it imports are wanted, so the package is
registered by its path and its `__init__` never runs.
"""

import sys
import types
from importlib.util import find_spec
from pathlib import Path

from loguru import logger

from speeedy_voice.assets import REPO
from speeedy_voice.voices import VOICES


def load_kmodel_class():
    if "kokoro" not in sys.modules:
        package = types.ModuleType("kokoro")
        package.__path__ = list(find_spec("kokoro").submodule_search_locations)
        sys.modules["kokoro"] = package
    # KModel.forward logs each sentence's phonemes, which loguru prints by default.
    logger.disable("kokoro")
    from kokoro.model import KModel

    return KModel


class KokoroModel:
    def __init__(self, root: Path | str):
        import torch

        self._torch = torch
        self._root = Path(root)
        self._model = load_kmodel_class()(
            repo_id=REPO,
            config=str(self._root / "config.json"),
            model=str(self._root / "kokoro-v1_0.pth"),
        ).eval()
        self.vocab: dict[str, int] = self._model.vocab
        self._voices: dict = {}

    def run(self, phonemes: str, voice: str, speed: float):
        """The samples at 24 kHz and the frames each input id lasts, pads included."""
        if voice not in VOICES:
            raise ValueError("unknown voice")
        if voice not in self._voices:
            path = self._root / "voices" / f"{voice}.pt"
            self._voices[voice] = self._torch.load(path, map_location="cpu", weights_only=True)
        # A voice holds one style row per phoneme count.
        style = self._voices[voice][len(phonemes) - 1]
        output = self._model(phonemes, style, speed, return_output=True)
        return output.audio.numpy(), output.pred_dur.tolist()
