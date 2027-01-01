# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- **Quiz me for free Accounts, 18+ sign-in, and per-Account permission**: anyone signed in with a free Account (18 or older) now gets 3 AI quizzes a day (resetting at 00:00 UTC, shown in your own time). Free quizzes share half of Speeedy's monthly AI budget and can pause until next month if it runs out, while Plus carries on. Plus includes 300 AI quizzes a month with no daily limit. Making a new Account now requires confirming you are 18 or older; existing Accounts without that confirmation are asked once before their first AI quiz. Permission to send text through OpenRouter to Doubleword is recorded per Account and can be withdrawn any time in reader settings (stopping sends in other open tabs too). Every quiz carries an "AI quiz" heading, an accuracy reminder, a machine-readable AI-generated mark, and shows "the sentence the AI used" for each answer.
- Free Accounts that have used AI now stay until 12 months after their last Sign-in was used (or until you delete them), instead of going after 7 days. Unused Accounts still go after 7 days. When Plus or a Plus trial ends, your synced copy and billing profile still go after 30 days, while your free Account and Sign-ins stay.
- The Privacy Policy and Terms now describe Quiz me through OpenRouter and Doubleword accurately (including European routing, abuse-flagged text, service records outside Europe, budget pauses, and trial retention) and leave Catch me up out while it remains off.
- The reader is calmer on a phone. The site menu, mute, the keyboard shortcuts, Study / Read / Skim and feedback no longer take room there: "New text" leads to the Library, and the rest is in the settings. Every skip button stays, Play sits in the middle of them, and the chapter buttons appear only in a text that has chapters.
- The small card about my other projects now takes turns between two of them. It still stays out of reading, and Plus still turns it off.
- The line under the home page headline now says you can listen along and that Speeedy keeps your place. Speeedy also counts, anonymously, whether Listen started on the full text or on one word at a time.
- With each text keeping its own speed: "Set WPM" in the Command Palette works with no text open and sets your usual speed. "Reset all settings" also clears the open text's own speed. A Preset with a speed changes only the open text's speed. When you make a Share Link for a text already in your Library, it offers that text's speed.
- In RSVP's paused full text, tapping a word now takes you to the start of its sentence, so you read it whole. Reading stays paused until you press Play. In Pacer and Listen a tap still goes to the word you tapped.
- Plus no longer lists "Priority feedback & roadmap", and the home page no longer says Plus readers help choose what is built next.
- Pressing F keeps the word in place. Ticker marks where each word starts with two short ticks. Stats shows your reading history after your first Session, and the Theme editor shows the exact colour it uses for contrast.
- The home page fits narrow phones with text set to 200%. When you send Speeedy a page from your phone's share menu and it holds only a link, Speeedy says how to paste the text instead.
- The home page compares Free and Plus in plain rows. It now lists the same free features as the Plus page, and both name more of them.
- In the Speeedy Theme, a large word (text size above about 120% on a wide screen) now appears at once instead of fading in. With Words around on at high speed, that cutoff drops to about 110%. Words at the default size still fade in.
- While a text plays faster than 350 WPM (270 with Smart Speed), very large words on a wide screen are drawn smaller, so they don't flash. Pasted block characters and emoji are drawn smaller too. Your saved text size stays the same, and paused words are drawn at the size you chose.
- The home page now has a light background. You can paste text or open a file before you reach the speed demo.
- Your reading speed now stands out when you finish a text. It is left out when you read fewer than 20 words. You won't see the newsletter form when you sign in, check out, delete your Account or undo an email change.
- On phones, the speed and skip buttons and the progress bar are easier to tap. A short hint shows you where to look when you first try RSVP.
- **Reader settings** opens with font, text size, Pause on punctuation, Theme and mute. Open any other group with one press. Speeedy remembers which groups you leave open on this device.
- The reader's settings panel now uses larger headings in sentence case. The Close button fits on one line.
- **Listen** keeps more of the text on screen. Open Voice to change the voice or speed, download a voice or set a sleep timer.
- Speeedy may now show small promotions for other projects I make. There are still no third-party ads. Plus turns these promotions off unless you choose to see them.
- **Punctuation pauses**: dashes and the first word of a list item now hold like commas and paragraphs, and turning on the comma pause holds commas and semicolons more strongly than before.
- **Reading starts in the Library**: the Speeedy name inside the app opens it, and so does the reader when it has nothing open. One box takes pasted text, a file or "Try the demo", and pasting anywhere on the page fills it. Your recent texts are cards that resume in one tap, with the table a click away. On your first visit, one line offers the dyslexia-friendly font.
- **Themes**: Speeedy is the default, with 1.x's colours, faces and motion (the page fade, the drifting dot grid and the word flash), all off under reduced motion. Editorial (experimental) and Cozy are the other two. Every screen has the same layout in all three, and the word sits in the middle of the reader. The home page, the search pages and the learn and legal pages keep one look of their own, Editorial in light.
- **Listen waits for you**: switching to Listen while a text is playing no longer starts the voice. Press Play when you want to hear it.
- **The on-device voice is free for everyone again.** Download Kokoro once to listen offline. Every feature that is or has been free in Speeedy 2.0 stays free.

### Added
- **Quiz me**: a signed-in reader can choose Quiz me in Check yourself on an English text, give permission for their Account to send the part they just read through OpenRouter to Doubleword, and answer five AI-generated questions. Each answer shows the sentence the AI used, with a link to that place in the text. You can withdraw Quiz me permission or turn on "Hide AI features" in the reader's settings at any time. Throw out a bad question with a reason and it leaves your score. After a poor score Quiz me can suggest a speed about 10% slower, and after a perfect one about 5% faster (never above 450 WPM); your speed changes only if you accept, and you can undo it. Your score is saved with the speed you read that part at, and Training shows a Quiz me trend of its own. Each quiz is kept on this device only, so you can open it again for free, even offline, and it goes when its document goes.
- **Paste in the reader**: paste a text while reading and it opens straight away in place of the one you were reading, waiting for you to press Play. A note says so with an Undo button, which takes you back to the earlier text where you left it, at its own speed, and takes the pasted text out of your Library. A paste into a box, or while a window, Check yourself or a Lesson is open, never replaces your text.
- **Slower speeds**: the slowest reading speed is now 50 WPM instead of 100, as it was in 1.x.
- **One word in Listen**: choose "One word" in Listen's controls to see each word alone, in RSVP's spot, as the voice says it. Speeedy remembers your choice on this device, and switching never stops the voice.
- **Voices that can't follow words**: some voices only tell Speeedy when a sentence ends, not which word they're on. With one of these, One word shows the full text instead, with a note saying why, and the voice keeps reading. For English text, the note offers the on-device voice if your device can run it. Speeedy remembers these voices on this device (an unnamed browser default only until you leave), and One word comes back when you pick a voice that can follow words.
- **Voice button in RSVP**: press Voice to hear the text from the word you're on, shown one word at a time. Nothing plays until you press Play. "Back to RSVP", in the same spot, takes you back to silent reading at the word the voice reached. Both are in the Command Palette too.
- **Back to the sentence**: after a pause of 30 seconds or more, reading starts again at the beginning of the sentence you were in, or 40 words back in a very long one. It works however you press Play (the button, a key, a tap, your headset or lock screen, the end of a Pomodoro break) and when you open a text again later. It never moves you if you went somewhere else during the pause, or in Training. Turn it off with "Back to the sentence" in the pacing settings.
- **Each text keeps its own speed**: a speed you set while reading stays with that text, and new texts start at your usual speed. When the two differ, "Use for new texts too" beside the speed makes this text's speed your usual one. Your current speed becomes your usual speed, so nothing changes until you set one.
- With Sync on, each text's own speed is the same on all your devices. If you change it on two devices, the later change wins. Backups and "Download my data" include it too. A text you keep on this device only keeps its speed on this device. Backups made from now on need this version of Speeedy to restore; older backups restore as before.
- A page for people looking for a free SwiftRead alternative. It puts Speeedy's free plan beside SwiftRead's daily limits and prices, with the date they were checked, and lists what is coming next.
- **Fade words in**: a switch in the reader's settings, under Words, turns off the short fade each word has in the Speeedy Theme. Above 750 WPM (about 575 with Smart Speed), words now appear at once even with it on.
- **Check yourself**: when you pause after a few minutes of reading, or finish a longer text, a button beside Go to or under your numbers lets you see what you remember. The text is covered while you type it out, fill in missing words or just think. Then you see the text again, with the words you remembered underlined and the ones you missed filled in. Nothing you write is saved or scored. "Don't offer this again" turns the button off, and the reader's settings turn it back on.
- **The Course**: seven short Lessons in Training on choosing a pace that suits what you're reading. It starts with a reading test, then has you go back when your mind wanders, look for the speed where you start missing things, read two words at a time, skim and then read a text of your own, and follow along with a voice. The last Lesson repeats the test on a new passage and shows both results side by side. Lessons 1 and 2 are free and need no account; the other five are part of Plus.
- **Custom Themes**: pick four colours (Background, Text, Buttons and You are here) on top of Speeedy, Editorial or Cozy, for the light and dark side, and the whole app changes as you pick. Trying the editor is free. Saving up to 20 themes is part of Plus, and Sync puts them on every device. If Plus ends, the themes you saved still work.
- **Reader controls on phones**: the paused controls no longer overlap on small screens, and the reader's icon buttons (Go to, Feedback, the rewinds and skips) carry flat tooltips that stay out of the way while a text plays.
- **Presets by group and a Steady preset**: save a preset for just pacing, display, sound or Reading Mode and WPM and apply it without touching the rest, or pick Steady to turn off punctuation pauses, Smart Speed and Speed Ramp for one steady speed.
- **Share Links can suggest a pace and mode**: a Share Link can carry a reading speed, Reading Mode or Steady pacing, and opening a link with `?wpm=`, `?mode=` or `?steady=1` applies it to that visit only, with a Reset to yours button. Nothing is saved until you change that setting yourself.
- **Reader focus polish**: playback controls wake only after the pointer moves more than 3px, so a vibrating desk cannot flash them while you read. On desktop while paused, a quiet line shows the keys (`Space play · ←/→ skip · F focus · ? shortcuts`), which can be turned off in Reader settings. Returning to a tab that auto-paused says so, and clears as soon as you read on.
- **Forward paragraph and chapter skip**: skip forward by sentence (`→`), paragraph (`Shift+→`, or the transport button) and chapter (`]`, or the transport button), matching the backward rewinds.
- **Command Palette**: press `/` anywhere outside a field, or `Ctrl/Cmd+Shift+P`, to run app commands from the keyboard. Search matches the start of words across labels and aliases; themes, appearance, Sound Sets, Ambient Beds, presets, Library documents and pages are all a keystroke away. While a text is open it adds Speed Zones, Reading Modes, chapters, inline `Set WPM` and `Jump to %`. The sticky toggles for Pause on punctuation, Word Tick, Bionic and Mute stay open, and highlighting Themes, Sound Sets or reading fonts previews them live and reverts on Esc.
- **Activity Calendar and changelog mark**: /stats shows a free 52-week Activity Calendar of your reading days, with days that met your Daily Goal in the accent colour. The version link in the app footer carries a small "new" mark while the changelog has unread entries, and Shift-clicking it opens a local diagnostics panel for bug reports.
- **Server Voices in Listen** let Plus readers hear English text with each word highlighted. If the server goes offline, a Device Voice takes over at the next sentence. Replaying audio saved on this device costs no Voice Hours.
- **Links between the public pages**: the footer of the home page, the search pages, /learn and the other public pages lists every search page, the reading speed test and the /learn articles, and each search page ends with a few related pages.
- **Two more search pages and questions**: /rsvp-reader and /docx-speed-reader explain what the reader does with a text or a Word file, and they, the PDF page and the EPUB page end with a few common questions, also given to search engines as FAQ structured data. Both new pages are in the sitemap.
- **Sound**: Speeedy makes sound from the first run. In the app, buttons, links and switches make a short sound (the home page and the other public pages stay silent), and in the modes with no voice each word ticks, lower at a comma and lower still at the end of a sentence. Pomodoro plays 1.x's chimes. Sound settings has separate switches for interface sounds and the tick, the volumes, and five Sound Sets you can preview. A speaker button in the reader and Shift+S mute everything except a Listen voice.
- **Ambient Beds**: white, pink and brown noise, plus recordings of rain, a café and a fire. Layer as many as you like; they play while you read, and each has a preview. A recording is downloaded when you first turn it on and then kept on this device. Sound settings credits all three, which are in the public domain (CC0).
- **Profile and achievements**: a profile with your name and a photo, or your initials, carried over from 1.x if you set them there. It shows 20 achievements for words read, speed, streaks and texts finished, plus a few along the way: what is Next up, with a Dial for each, what you have Earned, and what is Still ahead. A dot on the avatar in the header marks anything New. "Show achievements" hides all of it on this device.
- **Session-end panel**: reading a text to its last word shows the Session's words, time and speed, and anything it unlocked, with a link to your profile. An unlock plays a short chime you can choose in Sound settings, or turn off with "Chime on unlock"; it stays silent whenever interface sounds are off or muted.
- **Live word demo**: the home page and the search pages show a short sample playing one word at a time, with no sound, and holding still if you ask your device for less motion. The home page also has "Try the demo" and a "Continue" link to your latest text.
- **Your 1.x Library comes with you**: on your first visit to 2.0 on the same site, your 1.x documents, your place in each, your reader settings and a daily goal set in minutes are carried over, and a notice says so once. Stats and Streaks start fresh. The Library has no limit now: 1.x quietly removed the oldest document past 20, so some documents may already be gone. 1.x itself stays at `/classic`.
- **Reader settings panel**: a sidebar on desktop and a sheet on phones, where every change applies at once. It holds pacing, words, the paused view, the progress bar, remove-citations and sound, and your settings stay on this device.
- **Colour tints**: peach, mint or parchment behind the reading text, with an intensity, on any theme. They are for comfort only, since the evidence that tints help reading is weak. Each theme caps the strength so the text keeps WCAG AA contrast.
- **Presets**: save the current reader settings, sound and Reading Mode under a name, and apply them again in one step.
- **Ticker mode**: a Reading Mode where one line of the text scrolls sideways at your speed, slowing for punctuation and paragraphs. Switching to or from it keeps your place.
- **Paused view**: while paused, RSVP can show the word, its sentence or the full text.
- **Tick pitch**: set the pitch of the tick on each word.
- **Pacing settings**: set the sentence pause (1 to 10), the paragraph pause (1 to 3), a comma pause and the pause after a closing aside, as in 1.x. The speed ramp now builds from your speed to a target speed over a length you choose.
- **Rewind step and start countdown**: a Words button and the J key go back by a number of words you set (5 to start with), beside the sentence, paragraph and chapter rewinds. RSVP can count 3, 2, 1 before it starts.
- **Display settings**: choose the theme's font, one of five monospace fonts or OpenDyslexic, and set the text size, weight, letter spacing, ORP offset, ORP colour and guide marks, or hide trailing punctuation. Pacer and Listen take the font, size and spacing.
- **Word settings**: Bionic emphasis, the focus position, 1 to 3 words of peripheral context on each side, and a colour each for quotes and asides. None of these changes the timing.
- **Training drills**: speed sprints and chunk-width practice on built-in passages, each followed by questions, with an optional warm-up ramp. Each drill keeps its own chart and table of results, and the Training page shows the latest one.
- **An article on the Optimal Recognition Point**: a new /learn page says where the idea of the marked letter comes from, how Speeedy picks it, and that no study has shown the marked letter itself helps.
- **Sign-in code limits per mailbox**: all the ways of writing one address (`+tags`, capitals, and dots at Gmail) share one limit of 20 sign-in codes a day, and email-change mail has its own limit of 10 a day, so no one can flood a mailbox with codes or use up its sign-in codes by asking to move an Account there. A code whose email fails to send no longer counts against any limit.
- **Sync carries more of your reading**: with Plus and Sync on, your Sessions, Training results, Daily Goal and reading preferences (speed, words per flash, pacing, ORP, Bionic, the dyslexia font and the rewind step) follow you between devices. A new device lists your Library first and downloads the texts in the background, newest first, with the progress on your account page, which also shows how much of the 1 GB you use. A document that doesn't fit, or is over 100 MB, stays on that device. Keeping a synced document on this device only asks first, since it removes it from your other devices, and a deleted document's Undo now drains a thin line over its five seconds.
- **You always know where Sync stands**: the account page says when Sync last ran, with Sync now, and what happened when it can't run: Speeedy unreachable, Plus ended (with the date your synced copy is kept until), signed out on this device, or an app too old to keep syncing. Your changes stay on the device meanwhile. Turning Sync off asks first and deletes the server copy, texts included; turning it on again shows the consent screen. Signing out can also remove your synced Library from that device, keeping anything not synced yet. If that removal fails, you stay signed in and can try again or sign out anyway. Your Server Voice and voice speed now sync too, while a Device Voice stays on its device. A document whose text never reached a device before its synced copy was deleted says so instead of waiting forever, and one saved by a newer Speeedy asks you to update.

### Fixed
- If you restart Plus, a missed payment notification can no longer cost you your subscription or your synced Library.
- After a Plus trial ends, Speeedy now deletes the server copy of your Library and settings after 30 days. Your free Account stays.
- Quiz me now tells you when you can try again after several failed quizzes. Failed quizzes still leave your uses intact.
- Server Voices start a very long sentence sooner: both of its halves are asked for at once, before the sentence after it.
- When your browser's storage stops answering, each Server Voice sentence no longer waits about 4 extra seconds.
- When another tab is using the Server Voice, Listen asks again once a second instead of in quick bursts, and the sentence you are hearing keeps its turn ahead of the ones after it.
- When you sign out or sign in as someone else, even in another tab, Listen pauses and no longer sends Server Voice sentences that were still waiting, so they never count against the next Account's Voice Hours. Listen then checks which voices the Account signed in now can use.
- Agreeing to send text to the Server Voice now counts for your Account only: someone else signing in on the same device is asked for themselves. If you agreed before, you aren't asked again. Practice in Training follows the same answer.
- If the voice server keeps failing to answer for you, Listen uses a Device Voice for up to a day instead of trying the server on every sentence.
- Signing out with "Also remove my synced Library from this device" now also removes the audio Listen saved on this device, so the next person using it can't play back what you listened to. If the saved audio can't be cleared, you are told so, and nothing is removed. If a tab saves more audio while you sign out and that can't be cleared, the page says so and lets you try again. A plain sign-out keeps both.
- After a sign-out that removed your synced Library, a text that was already open in another tab saves no more audio, even if you leave Listen there and come back. Sentences played again there are made again. A text you open afterwards saves its audio as usual.
- The screen no longer dims or locks while a text plays in RSVP, Pacer, Ticker or Listen, or while a paced Drill plays. It goes back to your device's own timer when you pause, reach the end, take a Pomodoro break or leave the page. If your browser doesn't support this, or refuses, reading carries on as before.
- On a phone with text at 200%, Play no longer covers the word count and Sentence in the reader's controls, in RSVP or Listen. Scroll to reach every control. The first-time RSVP hint is hidden there to save room.
- On a computer, the Play button no longer sits against the button to its right. It has the same room on both sides at every width.
- The menu at the top stays on one line on narrow windows and beside the reader's open settings.
- "Reset all settings" also puts back a usual speed you changed in another tab.
- If you change the text while its Share Link is being made, the page no longer shows a link to the old text.
- In Hindi and Urdu texts, the danda (।, ॥) and the Urdu full stop (۔) now end a sentence. Pauses there are a sentence's, and going back a sentence, Listen and Back to the sentence stop at the right word.
- On Linux, a long word at a large text size stays exactly the same size after you play and pause.
- Large text now opens at the right size in RSVP. When you turn your phone sideways, the word and the controls fit on screen together.
- Listen and Pacer show Hebrew paragraphs from right to left.
- Sign-in fits narrow phones at 200% text size.
- If Speeedy can't load your Account on the deletion page, you can try again.
- If checkout fails to open, the button keeps keyboard focus.
- Stats now says “1 Session”.
- **Your Account when Speeedy can't be reached**: the Account page now says when it couldn't load your Account and offers Try again. It used to show nothing, not even Sign in. Signing in by email moves straight to the code field once the code is sent, and a screen reader says where it went.
- **Pasting a link**: if you paste only a web address, Speeedy now says it can't open links and asks for the page's text. It used to open the reader on the letters of the address. Text that contains links still opens.
- **The launch price ends on time**: the home page and the Plus page stop showing it at the moment checkout stops giving it, 16 January 2027 at 23:59 UTC, even on a page left open. They and the Terms now say it is for an Account that has never had Plus, and give the same end date.
- If you pay for Plus yearly, your 20 Voice Hours now reset every month.
- **Voice Hours notes show your real limit**: the "used up" note names your own monthly hours, and the "running low" note comes at 90% of them and says how many hours are left, to the half hour.
- **Server Voices after a skip**: skipping or rewinding while sentences are loading no longer drops you to a Device Voice, and a sentence you skipped past is kept, so going back to it uses no more Voice Hours.
- **Home page demo under reduced motion**: when you ask your device for less motion, the word holds still at once, and the page no longer shows a Pause button that does nothing.
- **Arabic and Hebrew in RSVP** — words now read from right to left. Arabic letters stay joined across the highlighted letter.
- **The EPUB page on Kindle files** — /epub-speed-reader said MOBI and AZW3 books do not open yet. They do, as do FB2 files, when they have no DRM; the page says so now.
- **Two languages stays earned when you delete a text** — deleting a document no longer takes back Two languages or changes the date you earned it, on this device, after a backup restore, or when your other devices sync. Changing a text's language while it is still in your Library counts at once. ([#46](https://github.com/sami-29/speeedy/pull/46))
- **Joined words with 2+ words per flash** — the space next to the highlighted letter no longer disappears, so "a book" no longer shows as "abook". ([#23](https://github.com/sami-29/speeedy/issues/23))
- **Multi-word flashes on narrow screens** — a flash of several words now keeps its highlighted letter on the centre line. A flash too long for that moves left so it stays whole, as long as it fits the screen at all. ([#23](https://github.com/sami-29/speeedy/issues/23))

## [1.3.0] - 2026-06-26

### Added
- **Words per flash control** — configure how many words appear in each RSVP flash (1–5). Find it in Settings under "Words per flash".
- **West and South Slavic language support** — improved smart speed timing and punctuation detection for Polish, Czech, Slovak, Serbo-Croatian, Slovene, and Bulgarian text.

## [1.2.0] - 2026-05-30

### Added
- **Clipboard auto-load** — paste text (Ctrl+V / Cmd+V) anywhere on the app to instantly load it into the reader. In the main page, it populates the text field; in the active reader, it stops playback and loads a new document.
- **"Paste clipboard" button** — one-click button in the text input tab to pull text directly using the browser's Clipboard API.

## [1.1.0] - 2026-05-06

### Added
- **Ticker mode** — alternative to RSVP flash: text scrolls horizontally at your WPM pace. Speed, pause, and seek all work as normal. Toggle in Settings under "Ticker mode"
- **Remove citations toggle** — strips inline references like `[1]`, `[1-3]`, and `(Smith et al., 2020)` from text for distraction-free academic reading
- **Donate page: feature bounty section** — roadmap items (cloud sync, browser extension, mobile wrapper) that contributions help fund

## [1.0.0] - 2026-03-27

### Added
- RSVP reader with Optimal Recognition Point (ORP) alignment
- Smart speed that adapts timing based on word complexity
- Speed ramp to ease readers into faster sessions
- Bionic reading mode
- CJK & RTL support (Arabic, Hebrew) with ligature-aware rendering
- File support: PDF, DOCX, EPUB, TXT, Markdown, HTML, CSV, ODT, RTF
- Peripheral context ghost words for spatial awareness
- Pause view modes: focus, context, and full-text with click-to-seek
- Seekable progress bar — click or drag to jump to any position; pauses playback during drag and resumes when released
- Font size, font family, letter spacing, font weight, and ORP offset controls
- ORP guide markers
- Quote and aside colorization
- Countdown before playback
- Ambient white, pink, and brown noise with crossfade looping
- Click-synchronized reading sounds with pitch control
- Dyslexia mode with OpenDyslexic-style presentation and adjusted spacing
- Irlen syndrome overlays (peach, mint, parchment) with adjustable opacity
- Pomodoro timer with focus, break, and long-break phases
- Pomodoro break overlay with session progress, skip, and extend-by-5-min controls
- Pomodoro progress ring showing phase completion
- Pomodoro session persistence via sessionStorage
- 20-20-20 eye rest reminder during long focus sessions
- Reader auto-pauses when a break starts and auto-resumes when it ends
- Reading speed benchmark test with 10-question comprehension quiz
- Session history with WPM, words read, duration, and source title
- Daily word counts and 14-day activity chart
- Current streak and best streak tracking
- Reading goals and daily progress bar
- WPM trend sparkline chart
- Local-first profile with IndexedDB storage — no account, no server
- Profile export and import as `.speeedy` backup files
- Shareable public reading profile links with privacy opt-in
- Share cards for stats and self-promotion
- Local document library with resume support and deduplication
- Resume from saved progress with lookback context
- Optional **focus mode** for the RSVP reader: off by default; enable in **Settings** (“Focus mode (immersion)”) or toggle with **F**. While playing (or during the countdown), it hides the header, progress bar, bottom controls, and settings panel. Pausing shows the full UI again; the preference persists until toggled off
- Keyboard-first controls: Space, F (focus mode), Arrows, R, Escape, ?
- PWA support — installable and offline-capable
- Learn page explaining RSVP, ORP, and reading science with interactive demos
- Donation and support page with crypto wallets, QR codes, and supporters wall
- In-app changelog

[1.3.0]: https://github.com/sami-29/speeedy/releases/tag/v1.3.0
[1.2.0]: https://github.com/sami-29/speeedy/releases/tag/v1.2.0
[1.1.0]: https://github.com/sami-29/speeedy/releases/tag/v1.1.0
[1.0.0]: https://github.com/sami-29/speeedy/releases/tag/v1.0.0
