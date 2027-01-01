"""The Modal app: Speeedy's server voice. README.md says how to deploy it.

The first deploy fixes where requests are routed: Modal cannot move a deployed Function, so
`region` and `routing_region` must be right then.
"""

from pathlib import Path

import modal
from fastapi import Body

HERE = Path(__file__).resolve().parent
FFMPEG = "/opt/ffmpeg"
MODELS = "/models/kokoro"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("build-essential", "curl", "pkg-config", "xz-utils")
    # An LGPL FFmpeg of our own: the one in PyAV's wheel is GPL (x264, x265).
    .add_local_file(str(HERE / "scripts" / "build-ffmpeg.sh"), "/build/build-ffmpeg.sh", copy=True)
    .run_commands(f"bash /build/build-ffmpeg.sh {FFMPEG}")
    .env({"PKG_CONFIG_PATH": f"{FFMPEG}/lib/pkgconfig", "LD_LIBRARY_PATH": f"{FFMPEG}/lib"})
    .uv_sync(
        str(HERE),
        frozen=True,
        extra_options="--no-dev --no-binary-package av",
        uv_version="0.13.1",
    )
    .add_local_python_source("speeedy_voice", copy=True)
    # The copy is under /root, which a build step does not otherwise search.
    .workdir("/root")
    .run_commands(
        f"python -m speeedy_voice.licences {FFMPEG}",
        f"python -m speeedy_voice.assets {MODELS}",
    )
    # Everything is in the image: nothing is fetched while a sentence waits.
    .env({"HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1"})
)

app = modal.App("speeedy-voice")


# cpu and memory are the settings the cost estimate was measured with.
# `timeout` is one sentence's time: the Worker stops waiting after 20 s (MODAL_TIMEOUT_MS in
# worker/src/voice.ts), so anything longer is paid for and thrown away. A container's start
# (image, model load and warm-up, about 5 s when measured) has its own `startup_timeout`, so a
# cold start is never cut off; without it Modal applies `timeout` to startup as well.
# `max_containers` caps what a flood can spend: 10 containers cost about $1.50 an hour and,
# at a real-time factor of about 0.4, serve about 25 readers listening at once.
@app.cls(
    image=image,
    cpu=4,
    memory=4096,
    region="eu",
    routing_region="eu-west",
    scaledown_window=120,
    timeout=20,
    startup_timeout=120,
    max_containers=10,
)
class VoiceServer:
    @modal.enter()
    def load(self):
        from speeedy_voice.model import KokoroModel
        from speeedy_voice.synth import Synthesizer

        self.synthesizer = Synthesizer(KokoroModel(MODELS))
        self.synthesizer.warm()

    @modal.fastapi_endpoint(method="POST", requires_proxy_auth=True)
    def speak(self, payload: dict = Body(...)):
        from speeedy_voice.api import handle

        return handle(payload, self.synthesizer)
