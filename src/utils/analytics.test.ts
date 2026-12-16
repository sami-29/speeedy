import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { routePath, trackEvent, trackPageview } from "./analytics.js";

// What Umami's tracker builds on its own: the full address, hash and all. A 1.x share link
// puts the reader's text in the hash (`#/read/<base64 text>`), so that address must never
// be what reaches Umami.
const SECRET = "bXkgcHJpdmF0ZSBkb2N1bWVudCB0ZXh0";
const UMAMI_DEFAULTS = {
	website: "site",
	hostname: "speeedy.pages.dev",
	language: "en-US",
	screen: "1280x720",
	title: "Speeedy",
	url: `/#/read/${SECRET}?token=abc`,
	referrer: "",
};

type Sent = Record<string, unknown>;
let sent: Sent[];

beforeEach(() => {
	sent = [];
	window.location.hash = `#/read/${SECRET}`;
	window.umami = {
		// Mirrors the tracker: a string name is sent with its own address; a function gets
		// the defaults and returns what is sent.
		track: ((name: unknown, data?: unknown) => {
			if (typeof name === "function") sent.push(name({ ...UMAMI_DEFAULTS }));
			else sent.push({ ...UMAMI_DEFAULTS, name, data });
		}) as never,
	};
});

afterEach(() => {
	window.umami = undefined;
	window.location.hash = "";
});

describe("what reaches Umami", () => {
	it("a pageview carries the route only, never the hash's text", () => {
		trackPageview("/read");
		expect(sent).toHaveLength(1);
		expect(sent[0].url).toBe("/read");
		expect(JSON.stringify(sent)).not.toContain(SECRET);
	});

	it("an event carries the route it happened on, never the hash's text", () => {
		trackEvent("reader-opened", { words: 120 });
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			name: "reader-opened",
			data: { words: 120 },
			url: "/read",
		});
		expect(JSON.stringify(sent)).not.toContain(SECRET);
	});

	it("an event with no data still carries the route only", () => {
		window.location.hash = "";
		trackEvent("demo-loaded");
		expect(sent[0]).toMatchObject({ name: "demo-loaded", url: "/" });
	});
});

describe("the route a hash reports", () => {
	it("names a known route, with or without the slash", () => {
		expect(routePath(`#/read/${SECRET}`)).toBe("/read");
		expect(routePath(`#read/${SECRET}`)).toBe("/read");
		expect(routePath("#/benchmark")).toBe("/benchmark");
		expect(routePath("")).toBe("/");
	});

	it("reports anything it does not know as the landing page, so no text gets through", () => {
		expect(routePath(`#/read%2F${SECRET}`)).toBe("/");
		expect(routePath(`#${SECRET}`)).toBe("/");
		expect(routePath(`#/${SECRET}?x=1`)).toBe("/");
	});
});

describe("the Umami script tag", () => {
	const html = readFileSync("index.html", "utf8");
	const tag = html.match(/<script[^>]*cloud\.umami\.is[^>]*>/)?.[0] ?? "";

	it("does not track on its own, so no first load sends the raw address", () => {
		expect(tag).toContain('data-auto-track="false"');
	});

	it("drops the hash and query from any address it builds itself", () => {
		expect(tag).toContain('data-exclude-hash="true"');
		expect(tag).toContain('data-exclude-search="true"');
	});
});
