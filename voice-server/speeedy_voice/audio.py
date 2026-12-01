"""AAC-LC, mono, about 32 kb/s, in MP4: the one format every browser decodes."""

import io
from fractions import Fraction

import av
import numpy as np

SAMPLE_RATE = 24_000
BIT_RATE = 32_000


def encode_aac(samples: np.ndarray) -> bytes:
    """`samples` is mono float audio in -1..1. Time 0 of the decoded audio is the first
    sample given, so Word Timings need no correction."""
    buffer = io.BytesIO()
    with av.open(buffer, "w", format="mp4") as container:
        stream = container.add_stream("aac", rate=SAMPLE_RATE, layout="mono")
        stream.bit_rate = BIT_RATE
        frame = av.AudioFrame.from_ndarray(
            np.clip(samples, -1, 1).astype(np.float32).reshape(1, -1),
            format="fltp",
            layout="mono",
        )
        frame.sample_rate = SAMPLE_RATE
        # With a time on the frame, the packets start before zero and the MP4 edit list
        # skips the encoder's 1024 samples of delay. Without one, all audio plays 43 ms late.
        frame.pts = 0
        frame.time_base = Fraction(1, SAMPLE_RATE)
        for packet in (*stream.encode(frame), *stream.encode(None)):
            container.mux(packet)
    return buffer.getvalue()
