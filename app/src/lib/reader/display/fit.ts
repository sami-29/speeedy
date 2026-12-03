/**
 * What a flash measures on screen, in px at the scale it is drawn at now, and the room it
 * has. The pivot letter sits on the line in the middle of a box `2 * half` wide.
 */
export type FitInput = {
	/** Half the box the word is centred in: the room on each side of the line. */
	half: number;
	/** Space kept clear at the screen's edge. */
	pad: number;
	/** The stage's width. */
	stage: number;
	/** A flash of several words, which may run past the line to the right. */
	chunk: boolean;
	/** The scale the parts were measured at. */
	scale: number;
	before: number;
	pivot: number;
	after: number;
};

/** Finer steps than this only make the word flicker in size from one measure to the next. */
const STEP = 1000;

/**
 * The scale that fits a flash on screen with its pivot letter on the line: 1, or smaller
 * when a part is too long for its side.
 *
 * A word fits when its longer side and half its pivot fit one half of the box, so the pivot
 * stays on the line. A chunk keeps the layout it has always had: its before part must fit
 * the left half, and its after part may run on past the line while the whole flash fits
 * the stage; past that it is set smaller too.
 */
export function fitScale(input: FitInput): number {
	const { half, pad, stage, chunk, scale } = input;
	if (!(half > 0) || !(scale > 0)) return 1;
	// Back to the size the word has at full scale.
	const before = input.before / scale;
	const pivot = input.pivot / scale;
	const after = input.after / scale;
	const side = half - pad;
	const limits = [
		side / (before + pivot / 2),
		chunk
			? (stage - 2 * pad) / (before + pivot + after)
			: side / (after + pivot / 2),
	].filter((limit) => Number.isFinite(limit) && limit > 0);
	const fit = Math.min(1, ...limits);
	return Math.floor(fit * STEP) / STEP;
}
