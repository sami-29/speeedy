# Notice for ported code, downloaded data and the image's licences

## Ported or adapted code

- `speeedy_voice/g2p.py` (`G2P._resolve`) follows `G2P.__call__` in misaki's `en.py` (https://github.com/hexgrad/misaki, version 0.9.4). Copyright hexgrad, Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Changed from the original: it keeps each token's phonemes instead of merging a group, never looks up an entry across two text words, and calls its own fallback for the parts misaki cannot read.
- `speeedy_voice/timing.py` ports `KPipeline.join_timestamps` from Kokoro (https://github.com/hexgrad/kokoro), copyright hexgrad, Apache License 2.0. Changed from the original: returns one span per token.
- `speeedy_voice/words.py` ports this repository's own `packages/engine/src/tokenizer.ts`.

## In the image, never committed

| What | Source | Licence |
|---|---|---|
| Kokoro-82M weights and voices | https://huggingface.co/hexgrad/Kokoro-82M at the revision in `speeedy_voice/assets.py` | Apache License 2.0, as stated on the model card. |
| misaki's lexicons (`misaki/data`) | the misaki 0.9.4 wheel | The package is Apache License 2.0; the data files carry no notice of their own and their sources are not stated. |
| gruut's English lexicon and guesser (`gruut-lang-en` 2.0.1) | PyPI | Declared MIT. gruut does not state the lexicon's source. 123,735 of its 124,392 words are in CMUdict (BSD 2-clause), and gruut's repository has a `convert_cmudict.py`, so it appears to be CMUdict. The wheel also carries a second lexicon of eSpeak NG output (`gruut_lang_en/espeak/`), which the server never reads. |
| spaCy model `en_core_web_sm` 3.8.0 | spaCy's GitHub releases | MIT, as its metadata states. |
| FFmpeg 9.0.2 | https://ffmpeg.org, built by `scripts/build-ffmpeg.sh` | LGPL 2.1 or later: no `--enable-gpl`, no external library. |
| num2words | PyPI | LGPL, imported unmodified. |

## Why eSpeak and x264 are not here

`kokoro` requires `misaki[en]`, which brings `phonemizer-fork` (GPL-3.0) and `espeakng-loader` (the eSpeak NG library, GPL-3.0). `pyproject.toml` replaces `kokoro`'s dependency list so they are never installed, and only `kokoro.model` is imported. PyAV's wheels bundle an FFmpeg built with x264 and x265 (GPL), so the image builds PyAV against its own FFmpeg. `python -m speeedy_voice.licences` fails if any of these comes back.

A developer's own machine installs PyAV's wheel. That FFmpeg is used for tests only and is never shipped.
