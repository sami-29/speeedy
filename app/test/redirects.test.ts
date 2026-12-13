import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	builtPage,
	parseRedirects,
	rewriteFor,
} from "../scripts/static-redirects.ts";

// `vite preview` follows `static/_redirects` the way Cloudflare Pages does, so e2e loads the
// same HTML production serves: `/account/*` gets the fallback shell, whose inline scripts
// `scripts/csp-headers.ts` hashed. Without it, preview renders those pages itself, with an
// inline script no hash covers, and the CSP blocks it.

const rules = parseRedirects(
	readFileSync(join(import.meta.dirname, "../static/_redirects"), "utf8"),
);

describe("the preview server's rewrites", () => {
	it("reads the 200 rewrites from _redirects and skips comments", () => {
		expect(rules).toEqual([{ from: "/account/*", to: "/shell", status: 200 }]);
	});

	it("serves the fallback shell for every /account/* page, as Pages does", () => {
		for (const path of [
			"/account/checkout",
			"/account/checkout/return",
			"/account/sign-in",
			"/account/delete",
		]) {
			expect(rewriteFor(rules, path), path).toBe("/shell");
		}
	});

	it("leaves every other page to the prerendered build", () => {
		for (const path of ["/", "/account", "/library", "/reader/voice-lab"]) {
			expect(rewriteFor(rules, path), path).toBeUndefined();
		}
	});

	it("ignores redirects, which only Pages answers", () => {
		expect(
			rewriteFor(parseRedirects("/old /new 301\n/a/* /b 302"), "/old"),
		).toBeUndefined();
	});

	it("finds a clean URL's page in the build", () => {
		expect(builtPage("/shell")).toEqual(["shell.html", "shell/index.html"]);
		expect(builtPage("/")).toEqual(["index.html"]);
	});
});
