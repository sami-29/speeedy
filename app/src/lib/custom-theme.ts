import {
	channels,
	contrast,
	luminance,
	MARK_CONTRAST,
	mix,
	mixChannels,
	ratio,
	TEXT_CONTRAST,
} from "./colour.ts";
import { TINT_COLOURS, TINT_INTENSITY_RANGE } from "./reader/tint/settings.ts";
import { type Scheme, THEME_COLORS, type ThemeFamily } from "./theme.ts";

export type ThemeColours = Record<"paper" | "ink" | "accent" | "red", string>;

// The four editable swatches. The contrast tests check these against app.css.
const defaults = {
	speeedy: {
		light: { ink: "#18181b", accent: "#422ad5", red: "#dc2626" },
		dark: { ink: "#e6e9ef", accent: "#605dff", red: "#e63946" },
	},
	editorial: {
		light: { ink: "#111111", accent: "#d12d16", red: "#d12d16" },
		dark: { ink: "#ecece6", accent: "#ff5a3c", red: "#ff5a3c" },
	},
	cozy: {
		light: { ink: "#1e2a24", accent: "#1e2a24", red: "#a8431c" },
		dark: { ink: "#ede4d6", accent: "#ede4d6", red: "#e07b39" },
	},
};

export function startingColours(
	family: ThemeFamily,
	side: Scheme,
): ThemeColours {
	return { paper: THEME_COLORS[family][side], ...defaults[family][side] };
}

const BLACK = "#000000";
const WHITE = "#ffffff";

function label(fill: string) {
	return ratio(BLACK, fill) > ratio(WHITE, fill) ? BLACK : WHITE;
}

// Search towards each reachable end of the sRGB line. Keep the passing endpoint
// through rounding, and choose the smaller change when both directions work.
function nearest(pick: string, paper: string, minimum: number): string {
	if (ratio(pick, paper) >= minimum) return pick;
	let best = label(paper);
	let distance = Infinity;
	for (const end of [BLACK, WHITE]) {
		if (ratio(end, paper) < minimum) continue;
		let low = 0;
		let high = 1;
		for (let i = 0; i < 18; i++) {
			const mid = (low + high) / 2;
			if (ratio(mix(pick, end, mid), paper) >= minimum) high = mid;
			else low = mid;
		}
		const rgb = channels(pick);
		const change =
			high * Math.hypot(...channels(end).map((c, i) => c - (rgb[i] as number)));
		if (change < distance) {
			best = mix(pick, end, high);
			distance = change;
		}
	}
	return best;
}

export function customTheme(
	family: ThemeFamily,
	side: Scheme,
	colours: Partial<ThemeColours>,
) {
	const tokens = colourTokens({ ...startingColours(family, side), ...colours });
	return { tokens, tintMax: strongestTint(tokens) };
}

function colourTokens(picks: ThemeColours) {
	const { paper } = picks;
	const ink = nearest(picks.ink, paper, TEXT_CONTRAST);
	const accent = nearest(picks.accent, paper, MARK_CONTRAST);
	const red = nearest(picks.red, paper, MARK_CONTRAST);
	const onAccent = label(accent);
	const accentInk = nearest(accent, paper, TEXT_CONTRAST);
	// If the second sheet would cost the text its contrast, move away instead.
	const near = mix(paper, ink, 0.07);
	const paper2 =
		ratio(near, ink) >= TEXT_CONTRAST
			? near
			: mix(paper, luminance(ink) > luminance(paper) ? BLACK : WHITE, 0.07);
	function softInk(amount: number) {
		const soft = mix(ink, paper, amount);
		return ratio(soft, paper) >= TEXT_CONTRAST &&
			ratio(soft, paper2) >= TEXT_CONTRAST
			? soft
			: ink;
	}
	const ink2 = softInk(0.18);
	const ink3 = softInk(0.3);
	const highlight = pickHighlight(paper, accent, ink, ink2, ink3, red);
	return {
		paper,
		"paper-2": paper2,
		ink,
		"ink-2": ink2,
		"ink-3": ink3,
		rule: mix(paper, ink, 0.2),
		accent,
		"accent-ink": ratio(accentInk, paper2) >= MARK_CONTRAST ? accentInk : ink,
		"on-accent": onAccent,
		"accent-hover": mix(accent, onAccent === WHITE ? BLACK : WHITE, 0.18),
		highlight,
		red,
		"red-ink": nearest(red, paper, TEXT_CONTRAST),
		"on-red": label(red),
	};
}

function pickHighlight(
	paper: string,
	accent: string,
	ink: string,
	ink2: string,
	ink3: string,
	red: string,
): string {
	const readable = (ground: string) =>
		ratio(ink, ground) >= TEXT_CONTRAST &&
		ratio(ink2, ground) >= TEXT_CONTRAST &&
		ratio(ink3, ground) >= TEXT_CONTRAST &&
		ratio(red, ground) >= MARK_CONTRAST;
	for (let pct = 14; pct >= 4; pct -= 2) {
		const candidate = mix(paper, accent, pct / 100);
		if (readable(candidate)) return candidate;
	}
	const away = luminance(ink) > luminance(paper) ? BLACK : WHITE;
	for (let pct = 14; pct >= 4; pct -= 2) {
		const candidate = mix(paper, away, pct / 100);
		if (readable(candidate)) return candidate;
	}
	return paper;
}

// A cap must work at every typed percentage, not just full strength: a mix of opposing
// channels can be darkest partway through the slider.
const tints = Object.values(TINT_COLOURS).map(channels);

function strongestTint(tokens: ReturnType<typeof colourTokens>) {
	const paper = channels(tokens.paper);
	const text = [
		tokens.ink,
		tokens["ink-2"],
		tokens["ink-3"],
		tokens["red-ink"],
	];
	const marks = [tokens.red, tokens.accent];
	const inks = [...text, ...marks].map(luminance);
	const { min, max } = TINT_INTENSITY_RANGE;
	function passes(cap: number) {
		for (let intensity = max; intensity >= min; intensity--) {
			for (const tint of tints) {
				const ground = luminance(
					mixChannels(paper, tint, (intensity * cap) / 100),
				);
				for (const [index, ink] of inks.entries()) {
					const minimum = index < text.length ? TEXT_CONTRAST : MARK_CONTRAST;
					if (contrast(ground, ink) < minimum) return false;
				}
			}
		}
		return true;
	}
	// Strongest whole percentage of the overlay.
	for (let percent = 100; percent > 0; percent--) {
		if (passes(percent / 100)) return percent / 100;
	}
	return 0;
}
