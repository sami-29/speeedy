/** WCAG AA for text. */
export const TEXT_CONTRAST = 4.5;
/** WCAG AA for a large mark, such as the ORP letter. */
export const MARK_CONTRAST = 3;

export const HEX = /^#[0-9a-f]{6}$/i;

type RGB = [number, number, number];
export const channels = (hex: string): RGB => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
];

// A tint check visits many shades of the same channels. Linearise each byte once.
const linear = Array.from({ length: 256 }, (_, value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

export function luminance(colour: string | RGB): number {
	const [r, g, b] = typeof colour === "string" ? channels(colour) : colour;
	return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b];
}

export function ratio(a: string, b: string): number {
	return contrast(luminance(a), luminance(b));
}

export function contrast(a: number, b: number) {
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function mixChannels(under: RGB, top: RGB, alpha: number): RGB {
	const blend = (i: number) =>
		Math.round(top[i] * alpha + under[i] * (1 - alpha));
	return [blend(0), blend(1), blend(2)];
}

export function mix(paper: string, tint: string, alpha: number): string {
	return (
		"#" +
		mixChannels(channels(paper), channels(tint), alpha)
			.map((value) => value.toString(16).padStart(2, "0"))
			.join("")
	);
}
