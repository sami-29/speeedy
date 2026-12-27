# Speeedy

**Open-source speed reader in your browser: one word at a time, at a pace you choose.**

Paste text or open a file and read it with RSVP (Rapid Serial Visual Presentation): each word appears in the same spot, lined up on its ORP (Optimal Recognition Point) letter. Free, with no third-party ads and no account. Files and pasted text are read in your browser and stay on your device, unless you have Plus and turn on Sync or a server voice, which send text to Speeedy's server. Anonymous usage events and crash reports go through Speeedy's server without your IP address and never include what you read; the [privacy policy](https://speeedy.app/privacy) says what is collected and [the event list](https://speeedy.app/privacy/events) names every event.

**[speeedy.app](https://speeedy.app)**

> **Support the project:** if Speeedy helps you read, see [the ways to help](https://speeedy.app/support).

---

## What it does

### Reading Modes
- **RSVP**: one word (or a few) at a time in a fixed spot, from 100 to 1600 WPM, with sentence, paragraph and comma pauses and an optional speed ramp.
- **Pacer**: a highlight moves through the running text.
- **Ticker**: one line of text scrolls sideways at your speed.
- **Listen**: the text is read aloud and each word is highlighted as it is spoken. The built-in voice runs on your device after a one-time download; the browser's own voices are the fallback.

Press **M** to switch modes; your place is kept. Keyboard controls cover play and pause, rewinding by words, sentences, paragraphs and chapters, and speed (**?** lists them all).

### Files
PDF, EPUB, DOCX, DOC, ODT, RTF, MOBI, AZW3, FB2, HTML, Markdown, CSV and plain text, up to 100 MB. Books with DRM do not open, and Speeedy does not remove DRM. Scanned PDFs need OCR first.

### Display and comfort
- The theme's font, five monospace fonts or OpenDyslexic, with text size, weight, letter spacing and ORP offset and colour
- Bionic emphasis, peripheral context words, and colours for quotes and asides
- Colour tints (peach, mint, parchment), offered for comfort only: the evidence that tints help reading is weak
- Three Themes (Speeedy, Editorial, Cozy), each in light and dark, and an editor for your own colours (saving them is part of Plus)
- Focus mode, a Pomodoro timer, interface sounds, a per-word tick and ambient noise (white, pink, brown, rain, café, fire)

### Progress
- A [reading speed test](https://speeedy.app/reading-speed-test) with comprehension questions
- Stats, Streaks, a daily goal and achievements
- Training drills: speed sprints and chunk-width practice
- The Course: seven short Lessons on choosing a pace that suits the text (the first two are free)
- Check yourself: after a few minutes of reading, type what you remember or fill in missing words, then compare with the text
- A Library that keeps your place in every text, with backup and restore as one file

### Also
- Share Links: the text travels inside the link, after the `#`, so it never reaches a server
- An installable PWA that works offline
- A browser extension that sends the current page to the reader
- [Learn](https://speeedy.app/learn): short articles on what the reading research says, with sources
- **[Plus](https://speeedy.app/plus)** (paid, optional): syncs your Library, your place in each text and your stats between devices, and adds server voices, saved Custom Themes and Lessons 3 to 7 of the Course. Every feature that is or has been free in Speeedy 2.0 stays free.
- Speeedy 1.x stays available at [`/classic`](https://speeedy.app/classic/), and a returning reader's 1.x Library is carried over to 2.0

Speed reading has limits: comprehension tends to fall as speed rises well above your normal pace. The [Learn](https://speeedy.app/learn) articles cover what the studies found.

---

## Repository layout

A pnpm workspace:

| Path | What it is |
|------|------------|
| `app/` | The web app: SvelteKit (static adapter), Svelte 5, Tailwind CSS 4, Paraglide for messages |
| `packages/engine/` | The reading engine: tokenizer, ORP, pacing, timeline, stats and streaks |
| `packages/parsers/` | File parsers, run in a Web Worker |
| `packages/kokoro/` | The on-device Listen voice (Kokoro, run with ONNX Runtime Web) |
| `packages/contracts/` | Types and schemas shared by the app, the Worker and the extension |
| `packages/sync/` | The merge rules for Plus sync, shared by the app and the Worker |
| `worker/` | The Cloudflare Worker: accounts, sync, billing, voice and newsletter endpoints |
| `voice-server/` | The server voice for Plus (Python, on Modal) |
| `extension/` | The browser extension |
| `classic/` | Speeedy 1.x, frozen, served at `/classic/` |
| `twa/` | Placeholder for the Android app wrapper |
| `docs/` | Architecture decisions and notes |

---

## Getting started

**Prerequisites:** [Node.js](https://nodejs.org) 22.22.2+ and [pnpm](https://pnpm.io) (the version is pinned in `packageManager`).

```bash
git clone https://github.com/sami-29/speeedy.git
cd speeedy
pnpm install

pnpm --filter @speeedy/app dev   # start the app's dev server
```

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm build` | Build every package that has a build step |
| `pnpm typecheck` | Type-check the root and every package |
| `pnpm lint` | Biome, plus each package's own lint |
| `pnpm test:unit` | The workspace-shape tests and each package's unit tests (Vitest) |
| `pnpm test:worker` | The Worker's tests |
| `pnpm e2e` | Playwright end-to-end and axe accessibility tests, against a production build |

See [CONTRIBUTING.md](CONTRIBUTING.md) for code style, the commit hook and how to open a PR.

---

## Versioning

This project follows [Semantic Versioning](https://semver.org). See [CHANGELOG.md](CHANGELOG.md) for the release history.

---

## License

[MIT](LICENSE): free to use, modify and distribute.

The licence does not cover the Speeedy name or logo. Self-hosting is tolerated, not supported: there is no setup guide and no help running your own copy.
