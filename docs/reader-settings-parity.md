# Reader settings: 1.x parity

Each of the 45 fields in 1.x's `ReaderSettings` (`src/models/types.ts` on `main`) has one row here. Every row is **built** in 2.0, **owned** by a named ticket, or **dropped** with a reason. Ticket numbers refer to `.planning/issues/2.0/`.

2.0 keeps reader settings on this device only. They are in `localStorage` under these keys, and none of them is synced:

- `speeedy.reader`: `app/src/lib/reader/prefs.ts` (the Display and Words fields are defined in `app/src/lib/reader/display/settings.ts`)
- `speeedy.audio`: `app/src/lib/audio/prefs.ts`
- `speeedy.focus`: `app/src/lib/reader/focus.ts`
- `speeedy.presets`: `app/src/lib/reader/presets.ts`

The running Pomodoro timer (its phase, the time read and the rounds) is in `sessionStorage` under `speeedy.pomodoro`, so it lasts as long as the tab, as in 1.x (`app/src/lib/reader/pomodoro/timer.ts`).

The panel that holds them is `app/src/lib/reader/SettingsPanel.svelte`.

| # | 1.x field | Group | 2.0 | Where, or why not |
|---|---|---|---|---|
| 1 | wpm | core | built | `WpmSlider.svelte`; range 100 to 1600, default 250 (1.x: 50, 300) |
| 2 | fontSize | Display | built (#29) | "Text size", 50 to 250% of the usual size, which already follows the screen's width (1.x: 16 to 256px) |
| 3 | fontFamily | Display | built (#29) | "Font": the theme's own (the default) or JetBrains Mono, Fira Mono, Source Code Pro, Inconsolata, IBM Plex Mono, all self-hosted |
| 4 | highlightColor (ORP pivot) | Display | built (#29) | "Pivot colour", the theme's red until the reader picks one. "Colour the pivot letter" turns the marking off (new) |
| 5 | letterSpacing | Display | built (#29) | "Letter spacing", 0 to 0.5em as in 1.x |
| 6 | focusPosition | none | **dropped** | Unused in 1.x: no control sets it and nothing reads it. Owner signed off 2026-11-26 |
| 7 | pivotOffset | Display | built (#29) | "Pivot offset", -30 to 30% of the stage's width, 0 by default (1.x: -10, or -20 on a phone). The red line moves with the letter |
| 8 | sentencePauseMultiplier | Pacing | built (#74) | "Sentence pause" under "Pause on punctuation"; 1 to 10 in steps of 0.5, default 2 as in 1.x |
| 9 | showProgress | Reading features | built | Progress bar toggle in the panel. The chart keeps recording while it is hidden |
| 10 | focusModeEnabled | Reading features | built (#72) | the focus state, and "Focus when I press Play" in the panel |
| 11 | theme | Display | built (#78) | the theme control in the site header |
| 12 | chunkSize | Words | built | `ReadingSettings.svelte`, 1 to 5 |
| 13 | bionicMode | Words | built (#29) | "Bionic emphasis", RSVP only, off by default |
| 14 | smartSpeed | Pacing | built | `ReadingSettings.svelte` |
| 15 | speedRampEnabled | Pacing | built (#74) | "Speed ramp" in `ReadingSettings.svelte`; from your speed to the target, counted from Play |
| 16 | speedRampTarget | Pacing | built (#74) | "Target speed", 100 to 1600 WPM in steps of 25, default 500 as in 1.x (1.x's lowest is 50). "Ramp length" is new: 10 to 200 words, default 30 (1.x's fixed 30) |
| 17 | dyslexiaMode | Display | built (#29) | "Dyslexia font": OpenDyslexic with 1.x's wider spacing, described as a comfort choice. 1.x named the font but never loaded it |
| 18 | peripheralContext | Words | built (#29) | "Peripheral context", RSVP only, off by default (1.x: on) |
| 19 | peripheralContextCount | Words | built (#29) | "Words each side", 1 to 3, default 1 |
| 20 | showOrpGuides | Display | built (#29) | "Guide marks", off by default (1.x: on); the red line already marks the place |
| 21 | hidePunctuationInDisplay | Display | built (#29) | "Hide trailing punctuation"; the pauses stay |
| 22 | paragraphPauseMultiplier | Pacing | built (#74) | "Paragraph pause", 1 to 3 in steps of 0.1, default 1.8 as in 1.x |
| 23 | contextPauseOnClose | Pacing | built (#74) | "Pause after an aside", a switch, on by default; the extra time stays the fixed 1.15 of 1.x |
| 24 | colorizeQuotes | Words | built (#29) | "Colour quotes", off by default (1.x: on) |
| 25 | colorizeParens | Words | built (#29) | "Colour asides", off by default (1.x: on) |
| 26 | commaAsPause | Pacing | built (#74) | "Comma pause", a switch, off by default as in 1.x |
| 27 | rewindStep | Pacing | built (#74) | "Rewind step", 1 to 50 words, default 5 as in 1.x. Used by the Words button and the J key; 2.0's sentence, paragraph and chapter rewinds (#21) stay |
| 28 | bionicFocusPosition | Words | built (#29) | "Focus position": early, balanced or late. As in 1.x it moves the pivot letter within the word, with Bionic on or off |
| 29 | countdownEnabled | Pacing | built (#74) | "Start countdown", RSVP only; 3, 2, 1 at 800 ms each as in 1.x, off by default |
| 30 | clickSoundEnabled | Audio | built | "Tick on each word", in RSVP, Pacer and Ticker; default off (1.x: on) |
| 31 | clickSoundPitch | Audio | built | "Tick pitch", ×0.1 to ×3.0 in steps of 0.1 |
| 32 | ambientNoise | Audio | built | white, pink or brown noise |
| 33 | ambientVolume | Audio | built | default 30% (1.x: 50%) |
| 34 | irlenMode | Comfort | built (#77) | "Colour tint": none, peach, mint or parchment, 1.x's three colours. Drawn beneath the text (1.x laid it over the text) |
| 35 | irlenOpacity | Comfort | built (#77) | "Intensity", 10 to 100% in steps of 10, default 60%, of the strongest tint the theme allows at WCAG AA (1.x: an opacity, default 0.18; 60% of Paper's light cap is 0.2) |
| 36 | fontWeight | Display | built (#29) | "Font weight", 300 to 800; default 600, the weight the RSVP word already had (1.x: 400) |
| 37 | pauseView | Paused view | built | RSVP shows the word, its sentence or the full text while paused |
| 38 | quoteHighlightColor | Words | built (#29) | "Quote colour"; the default is a blue that passes AA on every theme |
| 39 | parenHighlightColor | Words | built (#29) | "Aside colour"; the default is a purple that passes AA on every theme |
| 40 | pomodoroReadMinutes | Pomodoro | built (#75) | "Focus", 5 to 120 minutes, default 25 as in 1.x. Counts only while reading |
| 41 | pomodoroBreakMinutes | Pomodoro | built (#75) | "Break", 1 to 60 minutes, default 5 as in 1.x |
| 42 | pomodoroLongBreakMinutes | Pomodoro | built (#75) | "Long break", 5 to 60 minutes, default 20 as in 1.x |
| 43 | pomodoroSessionsBeforeLongBreak | Pomodoro | built (#75) | "Rounds", 2 to 8, default 4 as in 1.x. Called rounds because a Session is something else in 2.0 |
| 44 | removeCitations | Reading features | built | Strips `[1]`-style and (Author, 2020)-style citations from pasted text and `.txt` files. Applies to the next text opened |
| 45 | tickerMode | Ticker | built (#76) | A Reading Mode, not a switch: pick Ticker in the Reading Mode group |

Totals: 44 built, 1 dropped. Pacer, Ticker and Listen show running text, so they take the font, text size, letter spacing and dyslexia font and none of the rows that draw one word.

## 2.0 settings in the same panel

| Setting | Panel group | Kept in |
|---|---|---|
| Reading Mode (RSVP, Pacer, Ticker, Listen) | Reading Mode | a preset only; the reader opens in its default mode |
| Speed Zones | Pacing | sets the WPM |
| Sound: volumes, ambient noise, tick, tick pitch | Audio | `speeedy.audio` |
| Voices and voice speed | Audio (Listen) | `speeedy.listen`. The controls stay beside the Listen view, and the panel points to them |
| Pomodoro timer on or off, and whether it is shown | Pomodoro | `speeedy.reader` |
| Named presets | Presets | `speeedy.presets`. A preset keeps the reader settings, the sound and the Reading Mode |
