// Whether a colour the reader picked can be read where it is drawn. A pick is held against
// the ground on screen (the theme's paper, with any tint over it), and gives way to the
// theme's own colour when it falls short: DESIGN.md's AA Floor covers the pair actually
// drawn, and a theme change can turn a good pick into a bad one.

import { HEX, mix, ratio } from "../../colour.ts";

export { MARK_CONTRAST, TEXT_CONTRAST } from "../../colour.ts";

/**
 * The pick if it reaches `minimum` against `ground`, else "" (the theme's colour). An empty
 * pick, or a ground that is not a plain `#rrggbb`, leaves things as they are.
 */
export function readableColour(
	pick: string,
	ground: string,
	minimum: number,
): string {
	if (!HEX.test(pick) || !HEX.test(ground)) return pick;
	return ratio(pick, ground) >= minimum ? pick : "";
}

/**
 * The colour behind the reading text: the paper, or the paper with the tint over it. The
 * tint's alpha is its intensity (a percentage) times the theme's cap, as `tint.css` mixes
 * it. "" when the paper is not a plain `#rrggbb`.
 */
export function groundOf({
	paper,
	tint,
	intensity = 0,
	max = 0,
}: {
	paper: string;
	tint?: string;
	intensity?: number;
	max?: number;
}): string {
	if (!HEX.test(paper)) return "";
	if (!tint || !HEX.test(tint)) return paper.toLowerCase();
	const alpha = (intensity * max) / 100;
	if (!Number.isFinite(alpha)) return paper.toLowerCase();
	return mix(paper, tint, alpha);
}

/** Read the ground off the root element's computed custom properties. */
export function readGround(root: HTMLElement): string {
	const style = getComputedStyle(root);
	const read = (name: string) => style.getPropertyValue(name).trim();
	return groundOf({
		paper: read("--color-paper"),
		tint: root.dataset.tint ? read("--tint-colour") : undefined,
		intensity: Number(read("--tint-intensity")),
		max: Number(read("--tint-max")),
	});
}
