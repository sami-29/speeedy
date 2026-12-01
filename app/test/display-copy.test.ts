import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The copy rules for the display aids: no claim that Bionic or the dyslexia font does
// anything for reading. `app/messages/en.json` is every word the panel prints.

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");
const messages = JSON.parse(read("../messages/en.json")) as Record<
	string,
	string
>;

const about = (stem: string) =>
	Object.entries(messages)
		.filter(([key]) => key.startsWith(stem))
		.map(([, value]) => value)
		.join(" ");

/** Words that would say an aid does something for the reader. */
const CLAIMS =
	/\b(help\w*|improv\w*|faster|easier|better|boost\w*|enhanc\w*|support\w*|focus\w*|guide the eye|readab\w*)\b/i;

describe("the display aids' copy", () => {
	it("never says Bionic helps", () => {
		const bionic = about("reader_bionic");
		expect(bionic).toContain("no gain");
		expect(bionic).not.toMatch(CLAIMS);
	});

	it("describes the dyslexia font as comfort only", () => {
		const font = about("reader_dyslexia");
		expect(font).toMatch(/comfort/i);
		expect(font).not.toMatch(CLAIMS);
	});
});

// The colours quotes and asides take until the reader picks their own.
describe("the quote and aside colours", () => {
	const css = () => read("../src/lib/reader/display/display.css");
	const block = (selector: string) => {
		const body = css().split(`\n${selector} {`)[1];
		return body?.slice(0, body.indexOf("}")) ?? "";
	};
	const colour = (body: string, name: string) =>
		body.match(new RegExp(`--reading-${name}: (#[0-9a-f]{6});`, "i"))?.[1] ??
		"";
	const luminance = (hex: string) => {
		const [r, g, b] = [1, 3, 5].map((i) => {
			const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		}) as [number, number, number];
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const contrast = (a: string, b: string) => {
		const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
			number,
			number,
		];
		return (hi + 0.05) / (lo + 0.05);
	};

	it("pass WCAG AA on every theme's ground", () => {
		const grounds = {
			":root": ["#eff1f1", "#f3f3f8", "#dce6de"],
			':root[data-scheme="dark"]': ["#111314", "#1a2027", "#1c1714"],
		};
		for (const [selector, papers] of Object.entries(grounds)) {
			for (const name of ["quote", "aside"]) {
				const ink = colour(block(selector), name);
				expect(ink, `${selector} ${name}`).toMatch(/^#/);
				for (const paper of papers) {
					expect(
						contrast(ink, paper),
						`${name} on ${paper}`,
					).toBeGreaterThanOrEqual(4.5);
				}
			}
		}
	});
});
