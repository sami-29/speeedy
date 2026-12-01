"""Loading Kokoro's model code without the GPL chain, and without its logging."""

import subprocess
import sys
from pathlib import Path

from loguru import logger

from speeedy_voice.model import load_kmodel_class

ROOT = Path(__file__).resolve().parent.parent


def test_the_model_class_loads_without_kokoros_pipeline_or_espeak():
    code = (
        "import sys; from speeedy_voice.model import load_kmodel_class; k = load_kmodel_class();"
        "bad = [m for m in sys.modules if 'espeak' in m or 'phonemizer' in m"
        " or m in ('kokoro.pipeline', 'misaki.espeak')];"
        "assert k.__name__ == 'KModel' and not bad, bad"
    )
    done = subprocess.run(
        [sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=300
    )
    assert done.returncode == 0, done.stderr


def test_kokoros_debug_logs_are_off():
    # KModel.forward logs the phonemes of every sentence at debug level, which loguru prints
    # by default. Phonemes are the text.
    load_kmodel_class()
    seen: list[str] = []
    sink = logger.add(seen.append, level=0)
    try:
        exec("from loguru import logger; logger.debug('CANARY')", {"__name__": "kokoro.model"})
    finally:
        logger.remove(sink)
    assert seen == []
