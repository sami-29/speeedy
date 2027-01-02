import { canonicalUnits } from "./matching.ts";
import {
	createSpeedCalculator,
	type RetypeResult,
	type SpeedCalculator,
} from "./speed.ts";
import { placeOf, type RetypePlace, type RetypeTarget } from "./target.ts";

export type TypingSessionOptions = {
	target: RetypeTarget;
	/** UTF-16 offset where this run starts (a saved place). Defaults to 0. */
	startOffset?: number;
	/** UTF-16 offset where this run must stop (sample end or document end). */
	endOffset?: number;
	now?: () => number;
	idleGapMs?: number;
	minWords?: number;
};

/** One typed character's mark in the field. */
export type InputMark = {
	/** UTF-16 start in the input. */
	start: number;
	/** UTF-16 end in the input. */
	end: number;
	/** The character as typed. */
	text: string;
	correct: boolean;
	/** The target text this character is being matched against, or empty past the end. */
	expected: string;
};

export type TypingSnapshot = {
	/** The committed field value. */
	input: string;
	/** True while an IME composition is in progress; its text is not judged yet. */
	composing: boolean;
	/** The composition preview, never judged. */
	composition: string;
	marks: readonly InputMark[];
	/** Target UTF-16 offset where the next typed character is matched. */
	cursor: number;
	/** Target UTF-16 offset where this run started. */
	start: number;
	/** Target UTF-16 offset where this run stops. */
	end: number;
	/** Words finished in the target before the cursor (document-wide). */
	finishedWords: number;
	place: RetypePlace;
	/** True when the cursor has reached `end`. */
	atEnd: boolean;
	correctChars: number;
	typedChars: number;
	activeMs: number;
	/** Numbers only; null until the minimum words are finished. */
	result: RetypeResult | null;
};

export type TypingSession = {
	snapshot(): TypingSnapshot;
	/** Sets the whole field value, as an input event does. */
	setInput(value: string): TypingSnapshot;
	backspace(): TypingSnapshot;
	beginComposition(): TypingSnapshot;
	/** Updates the unjudged composition preview. */
	compose(value: string): TypingSnapshot;
	/** Commits the composition once, judged as a whole. */
	endComposition(value?: string): TypingSnapshot;
	cancelComposition(): TypingSnapshot;
	/** Pasting is refused: the text is ignored and the state unchanged. */
	paste(text: string): TypingSnapshot;
	result(): RetypeResult | null;
	place(): RetypePlace;
};

type InputEntry = InputMark & { cursorAfter: number };

/** UTF-16 offset of the code point boundary at or just before `offset`. */
function codepointFloor(text: string, offset: number): number {
	if (!Number.isFinite(offset)) return 0;
	const wanted = Math.max(0, Math.min(text.length, Math.floor(offset)));
	let position = 0;
	for (const char of text) {
		const next = position + char.length;
		if (wanted < next) return position;
		position = next;
		if (position === wanted) return position;
	}
	return text.length;
}

export function createTypingSession(
	options: TypingSessionOptions,
): TypingSession {
	const { target } = options;
	const text = target.text;
	const startBoundary = codepointFloor(text, options.startOffset ?? 0);
	const endBoundary = Math.max(
		startBoundary,
		codepointFloor(text, options.endOffset ?? text.length),
	);

	const allUnits = canonicalUnits(text);
	const lowerBound = (offset: number, from: number): number => {
		let low = from;
		let high = allUnits.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			const unit = allUnits[middle];
			if (unit && unit.sourceStart < offset) low = middle + 1;
			else high = middle;
		}
		return low;
	};
	const base = lowerBound(startBoundary, 0);
	const windowEndUnit = lowerBound(endBoundary, base);
	const windowLength = windowEndUnit - base;

	const startFinishedWords = placeOf(
		target,
		startBoundary,
		endBoundary,
	).finishedWords;

	const speed: SpeedCalculator = createSpeedCalculator({
		now: options.now,
		idleGapMs: options.idleGapMs,
		minWords: options.minWords,
	});

	let input = "";
	let entries: InputEntry[] = [];
	let targetCursor = 0;
	let correctChars = 0;
	let composing = false;
	let composition = "";

	const targetUnit = (index: number) => allUnits[base + index];

	/** First unit index past the target code point that starts at `unitStart`. */
	const codepointUnitEnd = (unitStart: number): number => {
		const first = targetUnit(unitStart);
		if (!first || unitStart >= windowLength) return windowLength;
		let end = unitStart + 1;
		while (end < windowLength) {
			const next = targetUnit(end);
			if (!next || next.sourceStart !== first.sourceStart) break;
			end++;
		}
		return end;
	};

	const markEntry = (
		char: string,
		start: number,
		end: number,
		unitStart: number,
	): InputEntry => {
		const units = canonicalUnits(char);
		let correct = true;
		for (let index = 0; index < units.length; index++) {
			const source = units[index];
			const target = targetUnit(unitStart + index);
			if (
				!source ||
				unitStart + index >= windowLength ||
				!target ||
				target.unit !== source.unit
			) {
				correct = false;
				break;
			}
		}
		let cursorAfter = unitStart;
		let expected = "";
		if (correct) {
			cursorAfter = Math.min(windowLength, unitStart + units.length);
			const first = targetUnit(unitStart);
			const last = targetUnit(unitStart + units.length - 1);
			if (first && last)
				expected = text.slice(first.sourceStart, last.sourceEnd);
		} else if (unitStart < windowLength) {
			// A wrong character moves past one target character, never swallowing a
			// multi-unit ellipsis or the characters after a literal three dots.
			const next = codepointUnitEnd(unitStart);
			cursorAfter = next;
			const first = targetUnit(unitStart);
			const last = targetUnit(next - 1);
			if (first && last)
				expected = text.slice(first.sourceStart, last.sourceEnd);
		}
		return {
			start,
			end,
			text: char,
			correct,
			expected,
			cursorAfter,
		};
	};

	const rebuild = (value: string) => {
		input = value;
		entries = [];
		targetCursor = 0;
		correctChars = 0;
		let offset = 0;
		for (const char of value) {
			const entry = markEntry(char, offset, offset + char.length, targetCursor);
			entries.push(entry);
			targetCursor = entry.cursorAfter;
			if (entry.correct) correctChars++;
			offset += char.length;
		}
	};

	/**
	 * Applies a new committed value, reusing marks when it only appends or trims at the end
	 * (the common typing and backspace cases, O(1) per key on a long run).
	 */
	const applyCommitted = (value: string): boolean => {
		if (value === input) return false;
		if (value.startsWith(input)) {
			let offset = input.length;
			for (const char of value.slice(input.length)) {
				const entry = markEntry(
					char,
					offset,
					offset + char.length,
					targetCursor,
				);
				entries.push(entry);
				targetCursor = entry.cursorAfter;
				if (entry.correct) correctChars++;
				offset += char.length;
			}
			input = value;
			return true;
		}
		if (input.startsWith(value)) {
			const cut = entries.findIndex((entry) => entry.end > value.length);
			const crosses = cut !== -1 && (entries[cut]?.start ?? 0) < value.length;
			if (!crosses) {
				const removed = entries.splice(cut === -1 ? entries.length : cut);
				for (const entry of removed) {
					if (entry.correct) correctChars--;
				}
				targetCursor = entries[entries.length - 1]?.cursorAfter ?? 0;
				input = value;
				return true;
			}
		}
		rebuild(value);
		return true;
	};

	const currentCursor = (): number => {
		if (targetCursor >= windowLength) return endBoundary;
		return targetUnit(targetCursor)?.sourceStart ?? endBoundary;
	};

	const currentPlace = (): RetypePlace =>
		placeOf(target, currentCursor(), endBoundary);

	const noteSpeed = () => {
		const finished = Math.max(
			0,
			currentPlace().finishedWords - startFinishedWords,
		);
		speed.note({
			correctChars,
			typedChars: entries.length,
			words: finished,
		});
	};

	const snapshot = (): TypingSnapshot => {
		const cursor = currentCursor();
		const place = placeOf(target, cursor, endBoundary);
		return {
			input,
			composing,
			composition,
			marks: entries.map(({ start, end, text: typed, correct, expected }) => ({
				start,
				end,
				text: typed,
				correct,
				expected,
			})),
			cursor,
			start: startBoundary,
			end: endBoundary,
			finishedWords: place.finishedWords,
			place,
			atEnd: cursor >= endBoundary,
			correctChars,
			typedChars: entries.length,
			activeMs: speed.activeMs(),
			result: speed.result(),
		};
	};

	const commit = (value: string): TypingSnapshot => {
		if (applyCommitted(value)) noteSpeed();
		return snapshot();
	};

	return {
		snapshot,
		setInput(value) {
			if (composing) {
				composition = value;
				return snapshot();
			}
			return commit(value);
		},
		backspace() {
			if (composing || entries.length === 0) return snapshot();
			const last = entries[entries.length - 1];
			return commit(input.slice(0, last?.start ?? 0));
		},
		beginComposition() {
			if (!composing) {
				composing = true;
				composition = "";
			}
			return snapshot();
		},
		compose(value) {
			if (composing) composition = value;
			return snapshot();
		},
		endComposition(value) {
			if (!composing) {
				if (value !== undefined) return commit(value);
				return snapshot();
			}
			const final = value ?? composition;
			composing = false;
			composition = "";
			return commit(final);
		},
		cancelComposition() {
			composing = false;
			composition = "";
			return snapshot();
		},
		paste(_text) {
			return snapshot();
		},
		result: () => speed.result(),
		place: currentPlace,
	};
}
