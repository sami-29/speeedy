/** Idle gaps longer than this do not count toward typing time. */
export const IDLE_GAP_MS = 5_000;

/** Runs under this many finished words save no result. */
export const MIN_RUN_WORDS = 20;

export type RunCounts = {
	correctChars: number;
	typedChars: number;
	words: number;
};

/** The numbers of one Retype run. Numbers only: no text, title or document id. */
export type RetypeResult = {
	wpm: number;
	/** 0 to 100. */
	accuracy: number;
	correctChars: number;
	typedChars: number;
	words: number;
	activeMs: number;
};

/** Correct characters, five to a word, over active typing time. */
export function netWpm(correctChars: number, activeMs: number): number {
	if (!(correctChars > 0) || !(activeMs > 0)) return 0;
	const wpm = correctChars / 5 / (activeMs / 60_000);
	return Number.isFinite(wpm) ? wpm : 0;
}

/** Correct characters as a percentage of typed characters. */
export function accuracyPercent(
	correctChars: number,
	typedChars: number,
): number {
	if (!(typedChars > 0)) return 0;
	const percent = (correctChars / typedChars) * 100;
	return Number.isFinite(percent) ? percent : 0;
}

export type SpeedCalculator = {
	/** Records the current counts after a judged edit, at the injected clock's time. */
	note(counts: RunCounts, at?: number): void;
	/** Active typing time counted so far, in milliseconds. */
	activeMs(): number;
	/** The current numbers, even before the minimum words. */
	numbers(): RetypeResult;
	/** The result to save, or null while fewer than the minimum words are finished. */
	result(): RetypeResult | null;
};

export type SpeedCalculatorOptions = {
	now?: () => number;
	idleGapMs?: number;
	minWords?: number;
};

const count = (value: number): number =>
	Number.isFinite(value) && value > 0 ? value : 0;

export function createSpeedCalculator(
	options: SpeedCalculatorOptions = {},
): SpeedCalculator {
	const now = options.now ?? Date.now;
	const idleGapMs = options.idleGapMs ?? IDLE_GAP_MS;
	const minWords = options.minWords ?? MIN_RUN_WORDS;

	let lastAt: number | null = null;
	let active = 0;
	let latest: RunCounts = { correctChars: 0, typedChars: 0, words: 0 };

	const numbers = (): RetypeResult => ({
		wpm: netWpm(latest.correctChars, active),
		accuracy: accuracyPercent(latest.correctChars, latest.typedChars),
		correctChars: latest.correctChars,
		typedChars: latest.typedChars,
		words: latest.words,
		activeMs: active,
	});

	return {
		note(counts, at = now()) {
			latest = {
				correctChars: count(counts.correctChars),
				typedChars: count(counts.typedChars),
				words: count(counts.words),
			};
			if (lastAt !== null) {
				const delta = at - lastAt;
				if (delta > 0 && delta <= idleGapMs) active += delta;
			}
			lastAt = at;
		},
		activeMs: () => active,
		numbers,
		result: () => (latest.words >= minWords ? numbers() : null),
	};
}
