import { readFileSync } from "node:fs";

// The theme colour tokens, read straight from app.css with the theme blocks applied the way
// the cascade would. The contrast tests share this.

export const THEMES = ["paper", "classic", "cozy"] as const;
export const SCHEMES = ["light", "dark"] as const;

export type Tokens = Record<string, string>;

export const readCss = (path: string): string =>
	readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const css = readCss("../src/app.css");

function declarations(body: string): Tokens {
	const tokens: Tokens = {};
	for (const match of body.matchAll(
		/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi,
	)) {
		tokens[match[1]] = match[2].toLowerCase();
	}
	return tokens;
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

/** The colour tokens of a theme in light or dark. */
export function tokensFor(theme: string, scheme: string): Tokens {
	return Object.assign(
		{},
		base,
		...matchingBodies(css, { theme, scheme }).map(declarations),
	);
}
