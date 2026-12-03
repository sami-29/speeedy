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

// The colours quotes and asides take until the reader picks their own. Editorial has one hue, so
// the defaults are weights of the theme's ink, not hues of their own; their contrast is held
// by `theme-contrast.test.ts` (ink-2, ink-3) and `tint-contrast.test.ts` (every tint).
describe("the quote and aside colours", () => {
	const css = read("../src/lib/reader/display/display.css");

	it("are theme ink tokens, with no colour of their own", () => {
		expect(css).toMatch(/--reading-quote:\s*var\(--color-ink-2\);/);
		expect(css).toMatch(/--reading-aside:\s*var\(--color-ink-3\);/);
		expect(css).not.toMatch(/--reading-(quote|aside):\s*#/i);
	});
});
