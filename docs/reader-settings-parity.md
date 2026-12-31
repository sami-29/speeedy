# Reader settings: 1.x parity

Each of the 45 fields in 1.x's `ReaderSettings` (`src/models/types.ts` on `main`) has one row here. Every row is **built** in 2.0, **owned** by a named ticket, or **dropped** with a reason. Ticket numbers refer to `.planning/issues/2.0/`.

2.0 keeps reader settings on this device only. They are in `localStorage` under these keys, and none of them is synced:

- `speeedy.reader`: `app/src/lib/reader/prefs.ts` (the Display and Words fields are defined in `app/src/lib/reader/display/settings.ts`)
- `speeedy.audio`: `app/src/lib/audio/prefs.ts`
- `speeedy.focus`: `app/src/lib/reader/focus.ts`
- `speeedy.presets`: `app/src/lib/reader/presets.ts`

Two more keys sit beside them on the same terms, kept on this device and never synced:

- `speeedy.profile`: the profile name and photo, the "Show achievements" switch, and what was earned when the profile was last opened, so the rest shows as New (`app/src/lib/profile/prefs.ts`)
- `speeedy.library`: whether the Library shows cards or a table, and whether its first visit has offered the dyslexia font (`app/src/lib/library/library-prefs.ts`)

The running Pomodoro timer (its phase, the time read and the rounds) is in `sessionStorage` under `speeedy.pomodoro`, so it lasts as long as the tab, as in 1.x (`app/src/lib/reader/pomodoro/timer.ts`).

The panel that holds them is `app/src/lib/reader/SettingsPanel.svelte`.

| # | 1.x field | Group | 2.0 | Where, or why not |
|---|---|---|---|---|
| 1 | wpm | core | built | `WpmSlider.svelte`; range 50 to 1600 as in 1.x, default 250 (1.x: 300) |
| 2 | fontSize | Display | built (#29) | "Text size", 50 to 250% of the usual size, which already follows the screen's width (1.x: 16 to 256px) |
| 3 | fontFamily | Display | built (#29) | "Font": the theme's own (the default) or JetBrains Mono, Fira Mono, Source Code Pro, Inconsolata, IBM Plex Mono, all self-hosted |
| 4 | highlightColor (ORP pivot) | Display | built (#29) | "ORP colour", the theme's red until the reader picks one. "Colour the ORP" turns the marking off (new) |
| 5 | letterSpacing | Display | built (#29) | "Letter spacing", 0 to 0.5em as in 1.x |
| 6 | focusPosition | none | **dropped** | Unused in 1.x: no control sets it and nothing reads it. Owner signed off 2026-11-26 |
| 7 | pivotOffset | Display | built (#29) | "ORP offset", -30 to 30% of the stage's width, 0 by default (1.x: -10, or -20 on a phone). The red line moves with the letter |
| 8 | sentencePauseMultiplier | Pacing | built (#74) | "Sentence pause" under "Pause on punctuation"; 1 to 10 in steps of 0.5, default 2 as in 1.x |
| 9 | showProgress | Reading features | built | Progress bar toggle in the panel. The chart keeps recording while it is hidden |
| 10 | focusModeEnabled | Reading features | built (#72) | the focus state, and "Focus when I press Play" in the panel |
| 11 | theme | Display | built (#78) | the theme control in the site header |
| 12 | chunkSize | Words | built | `ReadingSettings.svelte`, 1 to 5 |
| 13 | bionicMode | Words | built (#29) | "Bionic emphasis", RSVP only, off by default |
| 14 | smartSpeed | Pacing | built | `ReadingSettings.svelte` |
| 15 | speedRampEnabled | Pacing | built (#74) | "Speed ramp" in `ReadingSettings.svelte`; from your speed to the target, counted from Play |
| 16 | speedRampTarget | Pacing | built (#74) | "Target speed", 50 to 1600 WPM in steps of 25, default 500 as in 1.x. "Ramp length" is new: 10 to 200 words, default 30 (1.x's fixed 30) |
| 17 | dyslexiaMode | Display | built (#29) | "Dyslexia font": OpenDyslexic with 1.x's wider spacing, described as a comfort choice. 1.x named the font but never loaded it |
| 18 | peripheralContext | Words | built (#29) | "Peripheral context", RSVP only, off by default (1.x: on) |
| 19 | peripheralContextCount | Words | built (#29) | "Words each side", 1 to 3, default 1 |
| 20 | showOrpGuides | Display | built (#29) | "Guide marks", on by default as in 1.x: a short red tick above and below the pivot letter |
| 21 | hidePunctuationInDisplay | Display | built (#29) | "Hide trailing punctuation"; the pauses stay |
| 22 | paragraphPauseMultiplier | Pacing | built (#74) | "Paragraph pause", 1 to 3 in steps of 0.1, default 1.8 as in 1.x |
| 23 | contextPauseOnClose | Pacing | built (#74) | "Pause after an aside", a switch, on by default; the extra time stays the fixed 1.15 of 1.x |
| 24 | colorizeQuotes | Words | built (#29) | "Colour quotes", off by default (1.x: on) |
| 25 | colorizeParens | Words | built (#29) | "Colour asides", off by default (1.x: on) |
| 26 | commaAsPause | Pacing | built (#74) | "Comma pause", a switch, off by default as in 1.x |
| 27 | rewindStep | Pacing | built (#74) | "Rewind step", 1 to 50 words, default 5 as in 1.x. Used by the Words button and the J key; 2.0's sentence, paragraph and chapter rewinds (#21) stay |
| 28 | bionicFocusPosition | Words | built (#29) | "Focus position": early, balanced or late. As in 1.x it moves the pivot letter within the word, with Bionic on or off |
| 29 | countdownEnabled | Pacing | built (#74) | "Start countdown", RSVP only; 3, 2, 1 at 800 ms each as in 1.x, off by default |
| 30 | clickSoundEnabled | Audio | built | "Tick on each word", in RSVP, Pacer and Ticker; default on, as in 1.x |
| 31 | clickSoundPitch | Audio | built | "Tick pitch", ×0.1 to ×3.0 in steps of 0.1 |
| 32 | ambientNoise | Audio | built | white, pink or brown noise |
| 33 | ambientVolume | Audio | built | default 30% (1.x: 50%) |
| 34 | irlenMode | Comfort | built (#77) | "Colour tint": none, peach, mint or parchment, 1.x's three colours. Drawn beneath the text (1.x laid it over the text) |
| 35 | irlenOpacity | Comfort | built (#77) | "Intensity", 10 to 100% in steps of 10, default 60%, of the strongest tint the theme allows at WCAG AA (1.x: an opacity, default 0.18; 60% of Speeedy's light cap is 0.24) |
| 36 | fontWeight | Display | built (#29) | "Font weight", 300 to 800; default 600, the weight the RSVP word already had (1.x: 400) |
| 37 | pauseView | Paused view | built | RSVP shows the word, its sentence or the running text while paused; the running text is the default (1.x: the word), and a tap on a word goes there |
| 38 | quoteHighlightColor | Words | built (#29) | "Quote colour"; the default is the theme's Soft Ink (`ink-2`), which passes AA on every theme |
| 39 | parenHighlightColor | Words | built (#29) | "Aside colour"; the default is the theme's Faint Ink (`ink-3`), which passes AA on every theme |
| 40 | pomodoroReadMinutes | Pomodoro | built (#75) | `pomodoroFocusMinutes` in 2.0. "Focus", 5 to 120 minutes, default 25 as in 1.x. Counts only while reading |
| 41 | pomodoroBreakMinutes | Pomodoro | built (#75) | "Break", 1 to 60 minutes, default 5 as in 1.x |
| 42 | pomodoroLongBreakMinutes | Pomodoro | built (#75) | "Long break", 5 to 60 minutes, default 20 as in 1.x |
| 43 | pomodoroSessionsBeforeLongBreak | Pomodoro | built (#75) | `pomodoroRounds` in 2.0. "Rounds", 2 to 8, default 4 as in 1.x. Called rounds because a Session is something else in 2.0 |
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

## What the 1.x import carries (#33)

On a device's first 2.0 load, the import (`app/src/lib/legacy-import/`) reads 1.x's `speeedy-db` read-only and carries every setting in the table above that 2.0 has, each held to 2.0's range. A setting the reader has already chosen in 2.0 is never overwritten. Two 1.x fields do not carry: `focusPosition` (unused in 1.x) and `tickerMode` (2.0 does not remember the Reading Mode). The test `app/test/legacy-settings.test.ts` checks that all 45 fields are in one list or the other.

| 1.x | 2.0 | Rule |
|---|---|---|
| `wpm`, `chunkSize` | `wpm`, `chunkSize` | Clamped to 2.0's range. 1.x's slowest speed, 50, is 2.0's too |
| `theme` (`light`, `dark`, `system`) | appearance | The Theme stays Speeedy, the default |
| `fontSize` | `textSize` | A share of 1.x's 80 px. 48 and 80 are 1.x's defaults and are not carried |
| `pivotOffset` | `pivotOffset` | Halved (1.x counts from half the reading area). -10 and -20 are 1.x's defaults and are not carried |
| `highlightColor`, `quoteHighlightColor`, `parenHighlightColor` | `orpColour`, `quoteColour`, `asideColour` | Only a colour that is not 1.x's default |
| `irlenMode`, `irlenOpacity` | `tint`, `tintIntensity` | Opacity is a share of 1.x's strongest, 0.5 |
| `clickSoundEnabled`, `clickSoundPitch`, `ambientNoise`, `ambientVolume` | tick, tick pitch, ambient noise, its volume | |
| `pomodoroReadMinutes`, `pomodoroSessionsBeforeLongBreak` | `pomodoroFocusMinutes`, `pomodoroRounds` | Renamed: Focus and Rounds in the panel |
| `focusModeEnabled` | Focus when I press Play | |
| `goals` | Daily Goal | Only a goal in minutes. A goal in words is dropped |
| `speeedy:last-doc-id` | the document `/reader` opens | When none is open |

The 1.x profile name and photo carry into `speeedy.profile`, unless the name is still the one 1.x gave every new profile. The emoji avatar is never read: 2.0 shows no emoji.

Everything else in the table carries by name with the same value. Sessions, totals, Streaks and the Benchmark baseline are not read: stats start fresh.
