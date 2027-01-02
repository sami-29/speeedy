import { readFileSync } from "node:fs";

// The theme colour tokens, read straight from app.css with the theme blocks applied the way
// the cascade would. The contrast tests share this.

export const THEMES = ["speeedy", "editorial", "cozy"] as const;
export const SCHEMES = ["light", "dark"] as const;

export type Tokens = Record<string, string>;

export const readCss = (path: string): string =>
	readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const css = readCss("../src/app.css");

function declarations(body: string): Tokens {
	const tokens: Tokens = {};
	for (const match of body.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)) {
		tokens[match[1]] = match[2].replace(/\s+/g, " ").trim().toLowerCase();
	}
	return tokens;
}

const channel = (hex: string, i: number) =>
	Number.parseInt(hex.slice(i, i + 2), 16);

/** A token's value as a hex colour: written as one, as another token, or as a mix of two. */
function resolve(tokens: Tokens, value: string): string | undefined {
	if (/^#[0-9a-f]{6}$/.test(value)) return value;
	const named = /^var\(--color-([a-z0-9-]+)\)$/.exec(value);
	if (named) return resolve(tokens, tokens[named[1]] ?? "");
	const mixed =
		/^color-mix\( ?in srgb, var\(--color-([a-z0-9-]+)\) (\d+)%, var\(--color-([a-z0-9-]+)\) ?\)$/.exec(
			value,
		);
	if (!mixed) return undefined;
	const first = resolve(tokens, tokens[mixed[1] as string] ?? "");
	const second = resolve(tokens, tokens[mixed[3] as string] ?? "");
	if (!first || !second) return undefined;
	const share = Number(mixed[2]) / 100;
	return `#${[1, 3, 5]
		.map((i) =>
			Math.round(channel(first, i) * share + channel(second, i) * (1 - share))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

/** The `:root` and `:root[data-x="y"]...` blocks, in source order, with the attributes each one needs. */
export function rootBlocks(source: string) {
	return [
		...source.matchAll(
			/^:root((?:\[data-[a-z]+="[a-z]+"\])*)\s*\{([\s\S]*?)\n\}/gm,
		),
	].map((match) => ({
		needs: Object.fromEntries(
			[...match[1].matchAll(/\[data-([a-z]+)="([a-z]+)"\]/g)].map((m) => [
				m[1],
				m[2],
			]),
		),
		body: match[2],
	}));
}

/** The bodies of the blocks that apply to `attrs`, weakest first, as in the cascade. */
export function matchingBodies(
	source: string,
	attrs: Record<string, string>,
): string[] {
	return (
		rootBlocks(source)
			.filter((block) =>
				Object.entries(block.needs).every(([k, v]) => attrs[k] === v),
			)
			// More attributes win, as in the cascade; source order breaks ties.
			.sort((a, b) => Object.keys(a.needs).length - Object.keys(b.needs).length)
			.map((block) => block.body)
	);
}

const base = declarations(
	/@theme static \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "",
);

/** The colour tokens of a theme in light or dark, each as a hex colour. */
export function tokensFor(theme: string, scheme: string): Tokens {
	const tokens: Tokens = Object.assign(
		{},
		base,
		...matchingBodies(css, { theme, scheme }).map(declarations),
	);
	return Object.fromEntries(
		Object.entries(tokens).flatMap(([name, value]) => {
			const colour = resolve(tokens, value);
			return colour ? [[name, colour]] : [];
		}),
	);
}

// [foreground, background, minimum]
export const pairs: [string, string, number][] = [
	["ink", "paper", 4.5],
	["paper", "ink", 4.5],
	["ink-2", "paper", 4.5],
	["ink-3", "paper", 4.5],
	["ink", "paper-2", 4.5],
	["ink-2", "paper-2", 4.5],
	["ink-3", "paper-2", 4.5],
	["red-ink", "paper", 4.5],
	["on-red", "red", 4.5],
	["on-accent", "accent", 4.5],
	["on-accent", "accent-hover", 4.5],
	// Accent text sits on the ground; on the second ground accent ink draws strokes only.
	["accent-ink", "paper", 4.5],
	["accent-ink", "paper-2", 3],
	// The large current Lesson number and the reading position, focus rings and button edge.
	["red", "paper", 3],
	["accent", "paper", 3],
	// Highlighted passages in paused full text: text weights and the current-word red mark.
	["ink", "highlight", 4.5],
	["ink-2", "highlight", 4.5],
	["ink-3", "highlight", 4.5],
	["red", "highlight", 3],
];

// The home page always uses Editorial light. Its speed selector uses the pressed
// segment colours and its Plus button sits on the second sheet.
export const homePairs: typeof pairs = [
	["on-pressed", "pressed", 4.5],
	["accent", "paper-2", 3],
	["accent-hover", "paper-2", 3],
];

// [what is drawn on the reading surface, minimum]
export const drawn: [string, number][] = [
	// The word, the text, the paused sentence, read words and the red a hovered link takes.
	["ink", 4.5],
	["ink-2", 4.5],
	["ink-3", 4.5],
	["red-ink", 4.5],
	// Quotes and asides take ink-2 and ink-3 until the reader picks their own colour
	// (display.css), so they are covered above.
	// The pivot letter and the countdown (large text), the axis, the current word's rule
	// and the focus ring.
	["red", 3],
	["accent", 3],
];
