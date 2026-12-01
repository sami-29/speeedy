// Whether a colour the reader picked can be read where it is drawn. A pick is held against
// the ground on screen (the theme's paper, with any tint over it), and gives way to the
// theme's own colour when it falls short: DESIGN.md's AA Floor covers the pair actually
// drawn, and a theme change can turn a good pick into a bad one.

/** WCAG AA for text. */
export const TEXT_CONTRAST = 4.5;
/** WCAG AA for a large mark, such as the ORP letter. */
export const MARK_CONTRAST = 3;

const HEX = /^#[0-9a-f]{6}$/i;

const channels = (hex: string): [number, number, number] => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
];

function luminance(hex: string): number {
	const [r, g, b] = channels(hex).map((value) => {
		const c = value / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (hi + 0.05) / (lo + 0.05);
}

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
	const top = channels(tint);
	const under = channels(paper);
	return `#${under
		.map((value, i) =>
			Math.round((top[i] as number) * alpha + value * (1 - alpha))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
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
