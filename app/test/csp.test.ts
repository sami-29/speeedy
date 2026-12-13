import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	contentSecurityPolicy,
	inlineScriptHashes,
	withPolicy,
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

	it("leaves a page with no inline script empty, rather than pretending it has one", () => {
		expect(inlineScriptHashes("<p>no scripts</p>")).toEqual([]);
	});
});

describe("contentSecurityPolicy", () => {
	const policy = contentSecurityPolicy(HASHES);

	it("allows the build's inline scripts by hash, never by 'unsafe-inline'", () => {
		const script = policy
			.split("; ")
			.find((part) => part.startsWith("script-src"));
		expect(script).toContain("'self'");
		for (const hash of HASHES) expect(script).toContain(hash);
		expect(script).not.toContain("'unsafe-inline'");
		expect(script).toContain("'wasm-unsafe-eval'");
	});

	it("reaches nothing but the site, the Turnstile widget and the voice's pinned downloads", () => {
		expect(policy).toContain("default-src 'self'");
		// The on-device voice fetches its model from Hugging Face, which redirects to its CDN
		// (us.aws.cdn.hf.co), and its lexicon from GitHub (packages/kokoro/src/assets.ts).
		expect(policy).toContain(
			"connect-src 'self' https://challenges.cloudflare.com https://huggingface.co https://*.hf.co https://raw.githubusercontent.com",
		);
		expect(policy).toContain("frame-src https://challenges.cloudflare.com");
		expect(policy).toContain("script-src 'self'");
	});

	it("refuses plugins, a foreign base and posting a form elsewhere", () => {
		expect(policy).toContain("object-src 'none'");
		expect(policy).toContain("base-uri 'self'");
		expect(policy).toContain("form-action 'self'");
		expect(policy).toContain("frame-ancestors 'none'");
	});
});

describe("withPolicy", () => {
	const policy = contentSecurityPolicy(HASHES);

	it("replaces the /* block's own policy instead of adding a second /* block", () => {
		const headers =
			"# site\n/*\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: frame-ancestors 'none'\n/account\n  X-Robots-Tag: noindex\n";
		const patched = withPolicy(headers, policy);
		expect(
			patched.split("\n").filter((line) => line.trim() === "/*"),
		).toHaveLength(1);
		expect(
			patched
				.split("\n")
				.filter((line) => /Content-Security-Policy:/i.test(line)),
		).toHaveLength(1);
		expect(patched).toContain("X-Content-Type-Options: nosniff");
		expect(patched).toContain("/account\n  X-Robots-Tag: noindex");
	});

	it("adds the policy to a /* block that has none", () => {
		const patched = withPolicy(
			"/*\n  X-Content-Type-Options: nosniff\n",
			policy,
		);
		expect(patched).toContain(`Content-Security-Policy: ${policy}`);
	});

	it("refuses a file with no /* block, rather than writing a policy nothing serves", () => {
		expect(() =>
			withPolicy("/account\n  X-Robots-Tag: noindex\n", policy),
		).toThrow();
	});

	it("patches the real _headers and keeps its host and app rules", () => {
		const real = readFileSync(
			join(import.meta.dirname, "../static/_headers"),
			"utf8",
		);
		const patched = withPolicy(real, policy);
		for (const kept of [
			"https://*.speeedy-13e.pages.dev/*",
			"/account/*",
			"/reader",
			"Cross-Origin-Embedder-Policy: credentialless",
		]) {
			expect(patched, kept).toContain(kept);
		}
		expect(
			patched
				.split("\n")
				.filter((line) => /Content-Security-Policy:/i.test(line)),
		).toHaveLength(1);
	});
});
