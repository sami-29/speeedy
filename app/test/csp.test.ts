import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	contentSecurityPolicies,
	inlineScriptHashes,
	PAGES_LINE_LIMIT,
	withPolicies,
} from "../scripts/csp.ts";

const PAGE = `<!doctype html><html><head>
<script>const a = 1;</script>
<script src="/_app/immutable/start.js"></script>
<script type="module">const b = 2;</script>
<script></script>
</head><body></body></html>`;

const HASHES = inlineScriptHashes(PAGE);

describe("inlineScriptHashes", () => {
	it("hashes the inline scripts and nothing else", () => {
		expect(HASHES).toHaveLength(2);
		for (const hash of HASHES)
			expect(hash).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/);
	});

	it("gives the same body the same hash, and a changed body a different one", () => {
		expect(inlineScriptHashes(PAGE)).toEqual(HASHES);
		const changed = inlineScriptHashes(
			PAGE.replace("const a = 1;", "const a = 2;"),
		);
		expect(changed).not.toEqual(HASHES);
	});

	it("skips JSON-LD and other JSON data blocks, which a browser never runs", () => {
		const withData = `${PAGE}<script type="application/ld+json">{"@type":"FAQPage"}</script><script type='application/json'>{}</script>`;
		expect(inlineScriptHashes(withData)).toEqual(HASHES);
	});

	it("leaves a page with no inline script empty, rather than pretending it has one", () => {
		expect(inlineScriptHashes("<p>no scripts</p>")).toEqual([]);
	});
});

describe("contentSecurityPolicies", () => {
	const [scripts, rest] = contentSecurityPolicies(HASHES);
	const both = `${scripts}, ${rest}`;

	it("allows the build's inline scripts by hash, never by 'unsafe-inline'", () => {
		// A browser enforces every policy it gets: a script runs only if both allow it, so the
		// hashes in the first decide, whatever the second says about scripts.
		expect(scripts.startsWith("script-src ")).toBe(true);
		expect(scripts).not.toContain(";");
		expect(scripts).toContain("'self'");
		for (const hash of HASHES) expect(scripts).toContain(hash);
		expect(scripts).not.toContain("'unsafe-inline'");
		expect(scripts).toContain("'wasm-unsafe-eval'");
		expect(scripts).toContain("https://challenges.cloudflare.com");
	});

	it("keeps the hashes out of the second policy, which still lets those scripts through", () => {
		for (const hash of HASHES) expect(rest).not.toContain(hash);
		expect(rest).toContain(
			"script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
		);
	});

	it("reaches nothing but the site, the Turnstile widget and the voice's pinned downloads", () => {
		expect(rest).toContain("default-src 'self'");
		// The on-device voice fetches its model from Hugging Face, which redirects to its CDN
		// (us.aws.cdn.hf.co), and its lexicon from GitHub (packages/kokoro/src/assets.ts).
		expect(rest).toContain(
			"connect-src 'self' https://challenges.cloudflare.com https://huggingface.co https://*.hf.co https://raw.githubusercontent.com",
		);
		expect(rest).toContain("frame-src https://challenges.cloudflare.com");
	});

	it("refuses plugins, a foreign base and posting a form elsewhere", () => {
		for (const directive of [
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
			"frame-ancestors 'none'",
		])
			expect(both).toContain(directive);
	});

	it("fits each policy on one Pages _headers line with the build's hashes and room to grow", () => {
		// Pages drops a _headers line over 2,000 characters without a word; on 2026-12-14 a
		// 2,064-character policy left speeedy.app with none at all.
		const many = Array.from(
			{ length: 30 },
			(_, i) => `'sha256-${String(i).padStart(43, "A")}='`,
		);
		for (const policy of contentSecurityPolicies(many))
			expect(`  Content-Security-Policy: ${policy}`.length).toBeLessThanOrEqual(
				PAGES_LINE_LIMIT,
			);
	});
});

describe("withPolicies", () => {
	const policies = contentSecurityPolicies(HASHES);
	const policyLines = (text: string) =>
		text.split("\n").filter((line) => /Content-Security-Policy:/i.test(line));

	it("replaces the /* block's own policy instead of adding a second /* block", () => {
		const headers =
			"# site\n/*\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: frame-ancestors 'none'\n/account\n  X-Robots-Tag: noindex\n";
		const patched = withPolicies(headers, policies);
		expect(
			patched.split("\n").filter((line) => line.trim() === "/*"),
		).toHaveLength(1);
		expect(policyLines(patched)).toEqual(
			policies.map((policy) => `  Content-Security-Policy: ${policy}`),
		);
		expect(patched).toContain("X-Content-Type-Options: nosniff");
		expect(patched).toContain("/account\n  X-Robots-Tag: noindex");
	});

	it("adds the policies to a /* block that has none", () => {
		const patched = withPolicies(
			"/*\n  X-Content-Type-Options: nosniff\n",
			policies,
		);
		for (const policy of policies)
			expect(patched).toContain(`Content-Security-Policy: ${policy}`);
	});

	it("refuses a file with no /* block, rather than writing a policy nothing serves", () => {
		expect(() =>
			withPolicies("/account\n  X-Robots-Tag: noindex\n", policies),
		).toThrow();
	});

	it("refuses a policy line Pages would drop", () => {
		const long = `default-src 'self' ${"x".repeat(PAGES_LINE_LIMIT)}`;
		expect(() =>
			withPolicies("/*\n  X-Content-Type-Options: nosniff\n", [long]),
		).toThrow(/2000|2,000|characters/);
	});

	it("patches the real _headers and keeps its host and app rules", () => {
		const real = readFileSync(
			join(import.meta.dirname, "../static/_headers"),
			"utf8",
		);
		const patched = withPolicies(real, policies);
		for (const kept of [
			"https://*.speeedy-13e.pages.dev/*",
			"/account/*",
			"/reader",
			"Cross-Origin-Embedder-Policy: credentialless",
		]) {
			expect(patched, kept).toContain(kept);
		}
		expect(policyLines(patched)).toHaveLength(2);
		// Both lines belong to the /* block: the rule above each is /*, not the file's last path.
		const lines = patched.split("\n");
		for (const line of policyLines(patched)) {
			const ruleAbove = lines
				.slice(0, lines.indexOf(line))
				.filter((l) => l.trim() !== "" && !l.startsWith("#") && !/^\s/.test(l))
				.at(-1);
			expect(ruleAbove).toBe("/*");
		}
	});
});
