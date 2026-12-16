# Voice server

Speeedy's server voice: [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) on CPU, on [Modal](https://modal.com), English only. One request is one sentence; the answer is its audio and the time of every word. Only the Speeedy Worker calls it.

## Request

`POST` with the `Modal-Key` and `Modal-Secret` headers of a Modal proxy-auth token.

```json
{ "text": "Hello there, reader.", "voice": "af_heart", "speed": 1 }
```

- `text`: one sentence, at most 500 characters as JavaScript counts them.
- `voice`: one of the 28 English voices in `speeedy_voice/voices.py` (20 American, 8 British).
- `speed`: 0.5 to 1.5; 1 if left out.

`{ "warm": true }` answers 204 with the model loaded and makes no audio.

## Answer

200, `audio/mp4`: AAC-LC, mono, 24 kHz, about 32 kb/s.

- `X-Word-Timings`: `[[offset, start, end], ...]`, one entry per text word. `offset` is where the word starts in `text`, in UTF-16 units; `start` and `end` are seconds into the audio. The words are the Reading Engine's (`tokenize` in `packages/engine`). A word that cannot be said has `start` equal to `end`, and the server logs `word-count-mismatch`.
- `X-Audio-Seconds`: the length of the audio.

400 with `{"error": "bad-request" | "too-long" | "unknown-voice" | "nothing-to-say"}`, or 500 with `{"error": "synthesis-failed"}`. The sentence is never logged.

## English text to sound

misaki with no eSpeak. misaki does not drop a word it does not know, but with no fallback it gives it no phonemes, so Kokoro would skip it (`test/test_g2p.py` checks this). Such a word goes through gruut-en, and if gruut has nothing to say (or reads an acronym as bare consonants) it is spelled letter by letter. Accents are dropped before gruut, which would otherwise skip the letter. A British voice uses misaki's British lexicon; gruut has only American English, so an unknown word sounds American.

## Tests

Python 3.12 and [uv](https://docs.astral.sh/uv/). No Modal account.

```bash
cd voice-server
uv sync
uv run python -m speeedy_voice.assets   # Kokoro's weights, about 350 MB, for the real-model tests
uv run pytest
uv run ruff check . && uv run ruff format --check .
```

- `test/test_real_model.py` is the only file that uses Kokoro's weights. It is skipped without them; `pnpm ci:local`, which runs all of the above, sets `REQUIRE_KOKORO_ASSETS=1`.
- Everything else uses a fake model (a tone, three frames per input id). The G2P tests use the real misaki lexicons, gruut and spaCy, which are installed packages.
- `test/fixtures/engine-words.json` is written by `node voice-server/scripts/engine-words.ts`; `golden-phonemes.json` by `uv run python scripts/golden_phonemes.py`.

The first import is slow (torch, transformers and spaCy).

## Licences

See [NOTICE.md](NOTICE.md). `python -m speeedy_voice.licences` fails on GPL code in what the image installs. It runs in two places:

- When Modal builds the image.
- In `pnpm ci:local`, before a push. `scripts/image_licences.py` takes the build steps from `app.py`, up to the check, and runs them in a local `linux/amd64` container with Docker. The first run builds FFmpeg and PyAV; later runs reuse Docker's layers. Without a running Docker it prints `licence check skipped: no Docker` and passes, so the image build is then the first check.

To run it alone, from `voice-server/`: `uv run python scripts/image_licences.py`.

A new kind of build step in `app.py` (another `modal.Image` method) stops the script until it learns that step. The GitHub CI job does not run the check.

## Deploy (owner)

Needs the owner's Modal account. Nothing here has been deployed.

1. In the Modal dashboard, set the Workspace budget to **$60 a month** (Settings, Usage and billing).
2. Create a proxy-auth token (Settings, Proxy Auth Tokens). Its two halves become Worker secrets.
3. From a checkout, in `voice-server/`: `uv sync && uv run modal setup`, then `uv run modal deploy app.py`.

**Check `region="eu"` and `routing_region="eu-west"` in `app.py` before the first deploy.** Modal cannot change the routing region of a deployed Function.
