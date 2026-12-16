// The build's Content-Security-Policy. Cloudflare Pages serves `_headers` exactly as written,
// so the script hashes have to be computed and written between the build and the upload: this
// module hashes every inline script in the built HTML and assembles the policy around them.
//
// A hash covers one exact script body, which is what lets the theme script (it must run before
// first paint) and the 1.x hash mapper hooks.server.ts injects stay inline without
// 'unsafe-inline'. A body that changes changes its hash, and the policy follows in the same
// build, so the two cannot drift apart.
import { createHash } from "node:crypto";

/** Inline scripts only: a `src=` script is covered by 'self'. */
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;

/**
 * A JSON data block, such as the JSON-LD a search page carries. A browser never runs it, so
 * script-src does not apply and its hash would only take room on Pages' 2,000-character line.
 */
const DATA_BLOCK = /\btype\s*=\s*["']?application\/(?:ld\+)?json\b/i;

const TURNSTILE = "https://challenges.cloudflare.com";

/**
 * Where the on-device voice downloads its pinned, hash-checked files (packages/kokoro/src/assets.ts):
 * the model from Hugging Face, which redirects to its CDN, and the lexicon from GitHub.
 */
const VOICE_DOWNLOADS = [
	"https://huggingface.co",
	"https://*.hf.co",
	"https://raw.githubusercontent.com",
];

/** The sha256 of every inline script in one page, in `'sha256-…'` form for a CSP. */
export function inlineScriptHashes(html: string): string[] {
	const hashes = new Set<string>();
	for (const match of html.matchAll(INLINE_SCRIPT)) {
		if (DATA_BLOCK.test(match[1] ?? "")) continue;
		const body = match[2] ?? "";
		if (body.trim() === "") continue;
		const digest = createHash("sha256").update(body, "utf8").digest("base64");
		hashes.add(`'sha256-${digest}'`);
	}
	return [...hashes];
}

/** Pages drops any `_headers` line longer than this, silently. */
export const PAGES_LINE_LIMIT = 2000;

/**
 * The policies for every page, as two `Content-Security-Policy` lines. One line could not hold
 * them: the build's script hashes alone come close to Pages' 2,000-character line limit, and a
 * longer line is dropped with nothing in its place. A browser enforces every policy it gets, so
 * splitting changes nothing about what runs: the first allows scripts only by 'self', hash, the
 * Turnstile origin and 'wasm-unsafe-eval' (the on-device voice's WebAssembly); the second holds
 * the rest, with a script-src that defers to the first. Same-origin throughout, except the
 * Turnstile widget (its script, frame and calls) and the on-device voice's downloads.
 * `'unsafe-inline'` in style-src covers inline `style` attributes only.
 */
export function contentSecurityPolicies(
	hashes: readonly string[],
): [scripts: string, rest: string] {
	const scripts = ["'self'", ...hashes, "'wasm-unsafe-eval'", TURNSTILE].join(
		" ",
	);
	const rest = [
		"default-src 'self'",
		`script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' ${TURNSTILE}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		"media-src 'self' blob:",
		`connect-src 'self' ${TURNSTILE} ${VOICE_DOWNLOADS.join(" ")}`,
		"worker-src 'self' blob:",
		`frame-src ${TURNSTILE}`,
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join("; ");
	return [`script-src ${scripts}`, rest];
}

/**
 * Rewrites the `/*` block of a `_headers` file to carry `policies`, one line each, and returns
 * the new text. It replaces that block's own `Content-Security-Policy` lines rather than adding
 * a second `/*` block: Pages drops a path declared twice, and every header in both blocks with
 * it. Pages joins the repeated header with a comma, which browsers read as separate policies.
 */
export function withPolicies(
	headers: string,
	policies: readonly string[],
): string {
	const policyLines = policies.map(
		(policy) => `  Content-Security-Policy: ${policy}`,
	);
	for (const line of policyLines)
		if (line.length > PAGES_LINE_LIMIT)
			throw new Error(
				`csp: a ${line.length}-character policy line; Pages drops any over ${PAGES_LINE_LIMIT} characters`,
			);
	const lines = headers.split(/\r?\n/);
	const start = lines.findIndex((line) => line.trim() === "/*");
	if (start < 0)
		throw new Error("_headers has no /* block to carry the policy");
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i] ?? "";
		// A blank line, a comment or the next path ends the block.
		if (line.trim() === "" || line.startsWith("#") || !/^\s/.test(line)) {
			end = i;
			break;
		}
	}
	const block = lines
		.slice(start, end)
		.filter((line) => !/^\s*Content-Security-Policy:/i.test(line));
	block.push(...policyLines);
	return [...lines.slice(0, start), ...block, ...lines.slice(end)].join("\n");
}
