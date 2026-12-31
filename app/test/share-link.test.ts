import { describe, expect, it } from "vitest";
import { parseUrlHints } from "../src/lib/reader/url-hints.ts";
import {
	SHARE_LINK_WARN_LENGTH,
	shareLinkIsLong,
	shareLinkUrl,
	shareQuery,
} from "../src/lib/share/link.ts";

describe("Share Link URL options", () => {
	it("adds no query when no option is chosen", () => {
		expect(shareQuery({})).toBe("");
		expect(shareLinkUrl("https://speeedy.app", "1.payload")).toBe(
			"https://speeedy.app/s#1.payload",
		);
	});

	it("adds mode, wpm and steady=1 in a stable order", () => {
		const options = { wpm: 220, mode: "pacer", steady: true } as const;
		expect(shareQuery(options)).toBe("?wpm=220&mode=pacer&steady=1");
		expect(shareLinkUrl("https://speeedy.app", "1.payload", options)).toBe(
			"https://speeedy.app/s?wpm=220&mode=pacer&steady=1#1.payload",
		);
	});

	it("clamps the shared speed to the reader's bounds", () => {
		expect(shareQuery({ wpm: 50 })).toBe("?wpm=50");
		expect(shareQuery({ wpm: 49 })).toBe("?wpm=50");
		expect(shareQuery({ wpm: 9999 })).toBe("?wpm=1600");
	});

	it("round-trips through the URL hint parser", () => {
		const url = new URL(
			shareLinkUrl("https://speeedy.app", "1.payload", {
				wpm: 300,
				mode: "ticker",
				steady: true,
			}),
		);
		expect(url.pathname).toBe("/s");
		expect(url.hash).toBe("#1.payload");
		expect(parseUrlHints(url.search)).toEqual({
			settings: { wpm: 300, punctuationPauses: false },
			mode: "ticker",
		});
	});

	it("warns only past 2,000 characters", () => {
		expect(SHARE_LINK_WARN_LENGTH).toBe(2000);
		expect(shareLinkIsLong("a".repeat(2000))).toBe(false);
		expect(shareLinkIsLong("a".repeat(2001))).toBe(true);
	});
});
