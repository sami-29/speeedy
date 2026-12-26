import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { headersFor, parseHeaders } from "../scripts/static-headers.ts";

const rules = parseHeaders(
	readFileSync(join(import.meta.dirname, "../static/_headers"), "utf8"),
);
const at = (path: string) =>
	Object.fromEntries(
		Object.entries(headersFor(rules, path)).map(([k, v]) => [
			k.toLowerCase(),
			v,
		]),
	);

describe("cross-origin isolation headers", () => {
	it("isolates /reader and the pages under it, for threaded WASM", () => {
		for (const path of ["/reader", "/reader/voice-lab"]) {
			expect(at(path)["cross-origin-opener-policy"], path).toBe("same-origin");
			expect(at(path)["cross-origin-embedder-policy"], path).toBe(
				"credentialless",
			);
		}
	});

	it("leaves every other page alone, so handoff, checkout return and sharing keep their opener", () => {
		for (const path of [
			"/",
			"/library",
			"/stats",
			"/training",
			"/s",
			"/s/abc",
			"/account",
			"/account/checkout/return",
			"/handoff",
			"/readers",
		]) {
			expect(at(path)["cross-origin-opener-policy"], path).toBeUndefined();
			expect(at(path)["cross-origin-embedder-policy"], path).toBeUndefined();
		}
	});

	it("keeps the noindex rule for app routes", () => {
		expect(at("/reader")["x-robots-tag"]).toBe("noindex");
		expect(at("/account/x")["x-robots-tag"]).toBe("noindex");
		expect(at("/training/sprints")["x-robots-tag"]).toBe("noindex");
		expect(at("/training/course")["x-robots-tag"]).toBe("noindex");
		expect(at("/training/course/1")["x-robots-tag"]).toBe("noindex");
		expect(at("/training/chunk-width")["x-robots-tag"]).toBe("noindex");
		expect(at("/")["x-robots-tag"]).toBeUndefined();
	});
});

describe("framing (ticket 99 security gate)", () => {
	it("lets no other site frame sign-in, checkout or the account page", () => {
		for (const path of [
			"/account",
			"/account/sign-in",
			"/account/checkout",
			"/account/checkout/return",
		]) {
			expect(at(path)["content-security-policy"], path).toBe(
				"frame-ancestors 'none'",
			);
			expect(at(path)["x-frame-options"], path).toBe("DENY");
		}
	});
});

describe("the site-wide block", () => {
	it("sends HSTS, refuses MIME sniffing and never allows framing, on public and app pages alike", () => {
		for (const path of [
			"/",
			"/learn",
			"/privacy",
			"/plus",
			"/reader",
			"/account/sign-in",
			"/classic/",
		]) {
			expect(at(path)["strict-transport-security"], path).toBe(
				"max-age=31536000; includeSubDomains",
			);
			expect(at(path)["x-content-type-options"], path).toBe("nosniff");
			expect(at(path)["content-security-policy"], path).toBe(
				"frame-ancestors 'none'",
			);
		}
	});
});

// Measured on speeedy.app on 2026-12-11: `/reader` was declared in two blocks, one for its
// noindex and one for the COOP/COEP the on-device voice needs, and the live host sent neither
// header. A merged list here cannot see that, so the file itself is checked for repeats.
describe("what Pages answers silently", () => {
	it("declares no path twice, which drops every header in both blocks", () => {
		const counts = new Map<string, number>();
		for (const rule of rules)
			counts.set(rule.pattern, (counts.get(rule.pattern) ?? 0) + 1);
		const repeated = [...counts].filter(([, count]) => count > 1);
		expect(repeated).toEqual([]);
	});
});

describe("a header set twice", () => {
	it("joins the values with a comma, as Pages does, so two policies both apply", () => {
		const rules = parseHeaders(
			"/*\n  Content-Security-Policy: script-src 'self'\n  Content-Security-Policy: default-src 'self'\n",
		);
		expect(headersFor(rules, "/")).toEqual({
			"Content-Security-Policy": "script-src 'self', default-src 'self'",
		});
	});
});

describe("parseHeaders", () => {
	it("reads Cloudflare's _headers format: exact paths, splats and comments", () => {
		const parsed = parseHeaders(
			"# comment\n/a\n  X-One: 1\n/b/*\n  X-Two: 2\n  X-Three: 3\nhttps://*.x.dev/*\n  X-Host: h\n",
		);
		expect(headersFor(parsed, "/a")).toEqual({ "X-One": "1" });
		expect(headersFor(parsed, "/a/b")).toEqual({});
		expect(headersFor(parsed, "/b/c/d")).toEqual({
			"X-Two": "2",
			"X-Three": "3",
		});
		// Host rules never match a bare path.
		expect(headersFor(parsed, "/")).toEqual({});
	});
});
