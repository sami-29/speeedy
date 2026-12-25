import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { SURFACES } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { parseChangelog } from "../src/lib/changelog.ts";
import {
	NEWSLETTER_OPEN,
	newsletterPageFor,
	showsFooterForm,
} from "../src/lib/newsletter.ts";
import { plusOffer, supportLinks } from "../src/lib/support.ts";
import { withThemeScript } from "../src/lib/theme-inline.ts";

describe("/support links per surface (ticket 65)", () => {
	it("hides the Ko-fi tip and the Plus line in the Android app, which has no payment UI", () => {
		expect(supportLinks("twa")).toEqual({ tip: false, plus: false });
	});

	it("shows both everywhere else", () => {
		for (const surface of SURFACES.filter((s) => s !== "twa")) {
			expect(supportLinks(surface), surface).toEqual({ tip: true, plus: true });
		}
	});
});

describe("what /plus offers per surface (ticket 99)", () => {
	it("shows the Android app no price, checkout, portal or sign-in, on sale or not", () => {
		for (const onSale of [true, false])
			expect(plusOffer("twa", onSale)).toEqual({
				price: false,
				checkout: false,
				portal: false,
				signIn: false,
			});
	});

	it("shows the price everywhere else, and checkout and sign-in only once Plus is on sale", () => {
		for (const surface of SURFACES.filter((s) => s !== "twa")) {
			expect(plusOffer(surface, false), surface).toEqual({
				price: true,
				checkout: false,
				portal: true,
				signIn: false,
			});
			expect(plusOffer(surface, true), surface).toEqual({
				price: true,
				checkout: true,
				portal: true,
				signIn: true,
			});
		}
	});
});

describe("the Android app is known before first paint (ticket 99 security gate)", () => {
	// /plus is prerendered as the web's page. The pre-paint script in app.html marks the TWA
	// so its CSS hides the price before the page hydrates and reads the surface itself.
	const html = withThemeScript(
		readFileSync(new URL("../src/app.html", import.meta.url), "utf8"),
	);
	const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

	function surfaceMark(
		referrer: string,
		tab: Record<string, string>,
		search = "",
		tabBlocked = false,
	) {
		const dataset: Record<string, string> = {};
		runInNewContext(script, {
			localStorage: { getItem: () => null },
			sessionStorage: {
				getItem: (key: string) => {
					if (tabBlocked) throw new Error("SecurityError");
					return tab[key] ?? null;
				},
			},
			matchMedia: () => ({ matches: false }),
			document: { documentElement: { dataset }, referrer },
			location: { search },
			URLSearchParams,
		});
		return dataset.surface;
	}

	it("marks a load whose address carries the TWA marker, with no referrer and the tab store blocked (ticket 103)", () => {
		expect(surfaceMark("", {}, "?ref=twa", true)).toBe("twa");
		expect(surfaceMark("", {}, "?x=1&ref=twa")).toBe("twa");
	});

	it("does not take another ref for the marker", () => {
		expect(surfaceMark("", {}, "?ref=play")).toBeUndefined();
		expect(surfaceMark("", {}, "?ref=TWA")).toBeUndefined();
	});

	it("marks a load from the Android app, and a reload in the same tab", () => {
		expect(surfaceMark("android-app://app.speeedy.twa/", {})).toBe("twa");
		expect(surfaceMark("", { "speeedy:twa": "1" })).toBe("twa");
	});

	it("marks nothing on the web", () => {
		expect(surfaceMark("https://www.google.com/", {})).toBeUndefined();
		expect(surfaceMark("", {})).toBeUndefined();
	});

	it("hides the price and checkout on /plus under that mark", () => {
		const page = readFileSync(
			new URL("../src/routes/plus/+page.svelte", import.meta.url),
			"utf8",
		);
		expect(page).toMatch(
			/:global\(html\[data-surface="twa"\]\) \.paid\s*\{\s*display: none;/,
		);
		expect(page).toContain('class="row paid" id="price"');
	});
});

describe("the newsletter block on the utility pages (tickets 61 and 65)", () => {
	it("gives /plus, /support and /changelog the full block instead of the footer form", () => {
		for (const path of ["/plus", "/support", "/changelog"]) {
			expect(showsFooterForm(path), path).toBe(false);
		}
		expect(showsFooterForm("/share-link")).toBe(NEWSLETTER_OPEN);
	});

	it("tags a signup from /plus as page plus, to count who waits for checkout", () => {
		expect(newsletterPageFor("/plus")).toBe("plus");
		expect(newsletterPageFor("/support")).toBe("support");
		expect(newsletterPageFor("/changelog")).toBe("changelog");
	});
});

describe("/changelog is built from CHANGELOG.md (ticket 65)", () => {
	const sample = [
		"# Changelog",
		"",
		"All notable changes. Based on [Keep a Changelog](https://keepachangelog.com/).",
		"",
		"## [Unreleased]",
		"",
		"### Added",
		"- **Sound**: ticks on each word, set in `prefs.ts`.",
		"- Plain line",
		"",
		"## [1.3.0] - 2026-06-26",
		"",
		"### Fixed",
		"- Fixed a thing",
		"",
		"[1.3.0]: https://github.com/sami-29/speeedy/releases/tag/v1.3.0",
	].join("\n");

	it("lists the entries newest first, the unreleased one under the next version", () => {
		const entries = parseChangelog(sample, "2.0.0");
		expect(
			entries.map(({ version, date, released }) => ({
				version,
				date,
				released,
			})),
		).toEqual([
			{ version: "2.0.0", date: undefined, released: false },
			{ version: "1.3.0", date: "2026-06-26", released: true },
		]);
	});

	it("keeps each group's items, with bold and code marked", () => {
		const [next] = parseChangelog(sample, "2.0.0");
		expect(next?.groups).toEqual([
			{
				heading: "Added",
				items: [
					[
						{ kind: "strong", text: "Sound" },
						{ kind: "text", text: ": ticks on each word, set in " },
						{ kind: "code", text: "prefs.ts" },
						{ kind: "text", text: "." },
					],
					[{ kind: "text", text: "Plain line" }],
				],
			},
		]);
	});

	it("turns a Markdown link into a link part", () => {
		const [next] = parseChangelog(
			"## [Unreleased]\n### Fixed\n- Two languages ([#46](https://github.com/sami-29/speeedy/pull/46))\n",
			"2.0.0",
		);
		expect(next?.groups[0]?.items[0]).toEqual([
			{ kind: "text", text: "Two languages (" },
			{
				kind: "link",
				text: "#46",
				href: "https://github.com/sami-29/speeedy/pull/46",
			},
			{ kind: "text", text: ")" },
		]);
	});

	it("reads the real file: 2.0.0 first, then every 1.x release", () => {
		const entries = parseChangelog(
			readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"),
			"2.0.0",
		);
		expect(entries.map((e) => e.version)).toEqual([
			"2.0.0",
			"1.3.0",
			"1.2.0",
			"1.1.0",
			"1.0.0",
		]);
		expect(entries[0]?.groups.map((g) => g.heading)).toEqual([
			"Changed",
			"Added",
			"Fixed",
		]);
	});
});
