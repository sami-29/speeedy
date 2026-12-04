import type { Clock } from "./clock";
import type { Engine } from "./engine";
import { localDate } from "./local-date";

/** What one stretch of reading leaves behind. */
export type SessionRecord = {
	/** The local calendar date the Session started on, `YYYY-MM-DD`. */
	date: string;
	/** When the Session started, in epoch milliseconds. */
	startedAt: number;
	/** Time spent playing. Paused and hidden time is left out. */
	activeMs: number;
	/** Frames actually shown. Words skipped by a seek are left out. */
	wordsRead: number;
	/** Words per minute over the active time, rounded. 0 when there was none. */
	wpm: number;
	/** Set when playback reached the document's last word, which also ends the Session. */
	finished?: true;
};

/** The two browser objects the tracker listens on. Tests pass fakes. */
export type PageTargets = {
	/** Receives `pagehide`. */
	window: EventTarget;
	/** Receives `visibilitychange`; `visibilityState` is read on each event. */
	document: EventTarget & { readonly visibilityState: string };
};

export type SessionTrackerOptions = {
	engine: Engine;
	/** The Clock the Engine runs on: active time is measured with it. */
	clock: Clock;
	/** Called with each finished Session. */
	save: (record: SessionRecord) => void;
	/** Called once as each Session starts: when reading first begins, and again after each save. */
	onStart?: (startedAt: number) => void;
	/** Wall-clock time in epoch milliseconds. Defaults to `Date.now`. */
	now?: () => number;
	/** IANA time zone for Session dates. Defaults to the reader's own. */
	timeZone?: string;
	/** Defaults to the browser's `window` and `document`, when there are any. */
	page?: PageTargets;
	/**
	 * Whether what plays is still read with the page hidden, because a voice says it (Listen).
	 * Asked each time. Then a hidden page counts like a visible one. Defaults to never.
	 */
	heardWhileHidden?: () => boolean;
};

export type SessionTracker = {
	/** Save the Session so far and start a fresh one. Saves nothing if nothing was read. */
	flush(): void;
	/** Stop listening to the Engine and the page. Does not save. */
	dispose(): void;
};

function browserPage(): PageTargets | undefined {
	const globals = globalThis as { window?: EventTarget; document?: unknown };
	if (!globals.window || !globals.document) return undefined;
	return {
		window: globals.window,
		document: globals.document as PageTargets["document"],
	};
}

/**
 * Counts a reader's Sessions from an Engine's Reading Events. Only time spent playing
 * counts, and only Frames that were shown: a seek moves the Cursor without counting the
 * words it jumps over. Nothing counts on a hidden page, unless a voice is heard there. A
 * Session belongs to the local date it started on. It is saved on `flush()`, on
 * `pagehide`, when the page becomes hidden (or, where a voice plays on, when it is paused
 * there), and when playback reaches the last word, which marks it `finished`.
 */
export function createSessionTracker({
	engine,
	clock,
	save,
	onStart,
	now = Date.now,
	timeZone,
	page = browserPage(),
	heardWhileHidden = () => false,
}: SessionTrackerOptions): SessionTracker {
	let startedAt: number | undefined;
	let activeMs = 0;
	let wordsRead = 0;
	let segmentStart: number | undefined;
	let lastShown: number | undefined;
	let hidden = page?.document.visibilityState === "hidden";
	/** Hidden, with nothing that can be heard: what the Engine does is not being read. */
	const away = () => hidden && !heardWhileHidden();

	const openSegment = () => {
		if (away() || segmentStart !== undefined) return;
		segmentStart = clock.now();
		if (startedAt === undefined) {
			startedAt = now();
			onStart?.(startedAt);
		}
	};

	const closeSegment = () => {
		if (segmentStart === undefined) return;
		activeMs += clock.now() - segmentStart;
		segmentStart = undefined;
	};

	const endSession = (reached: Pick<SessionRecord, "finished">) => {
		closeSegment();
		if (startedAt !== undefined && (activeMs > 0 || wordsRead > 0)) {
			save({
				date: localDate(startedAt, timeZone),
				startedAt,
				activeMs,
				wordsRead,
				wpm: activeMs > 0 ? Math.round((wordsRead / activeMs) * 60_000) : 0,
				...reached,
			});
		}
		startedAt = undefined;
		activeMs = 0;
		wordsRead = 0;
		if (engine.playing) openSegment();
	};

	// Takes no argument: it is also the `pagehide` listener.
	const flush = () => endSession({});

	const onEnd = () => {
		endSession({ finished: true });
		// Playing again is a new reading: its first Frame counts, even when it is this one.
		lastShown = undefined;
	};

	const onVisibilityChange = () => {
		if (page?.document.visibilityState === "hidden") {
			hidden = true;
			// A voice that plays on is the same reading run.
			if (!engine.playing || away()) flush();
		} else {
			hidden = false;
			if (engine.playing) openSegment();
		}
	};

	const onPause = () => {
		closeSegment();
		// Paused from the device's controls on a hidden page, which may never be seen again.
		if (hidden && heardWhileHidden()) flush();
	};

	const unsubscribe = [
		engine.on("play", openSegment),
		engine.on("pause", onPause),
		engine.on("end", onEnd),
		engine.on("seek", () => {
			lastShown = undefined;
		}),
		engine.on("frameShown", ({ index }) => {
			if (away() || index === lastShown) return;
			lastShown = index;
			wordsRead += 1;
		}),
	];
	page?.window.addEventListener("pagehide", flush);
	page?.document.addEventListener("visibilitychange", onVisibilityChange);

	return {
		flush,
		dispose() {
			for (const stop of unsubscribe) stop();
			page?.window.removeEventListener("pagehide", flush);
			page?.document.removeEventListener(
				"visibilitychange",
				onVisibilityChange,
			);
		},
	};
}
