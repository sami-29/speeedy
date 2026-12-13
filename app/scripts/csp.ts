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
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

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
		const body = match[1] ?? "";
		if (body.trim() === "") continue;
		const digest = createHash("sha256").update(body, "utf8").digest("base64");
		hashes.add(`'sha256-${digest}'`);
	}
	return [...hashes];
}

/**
 * The policy for every page. Same-origin throughout, except the Turnstile widget (its script,
 * the frame it draws and the calls it makes) and the on-device voice's downloads. `'wasm-unsafe-eval'` is the on-device voice, whose
 * runtime instantiates WebAssembly; `'unsafe-inline'` covers inline `style` attributes only.
 */
export function contentSecurityPolicy(hashes: readonly string[]): string {
	const script = ["'self'", ...hashes, "'wasm-unsafe-eval'", TURNSTILE].join(
		" ",
	);
	return [
		"default-src 'self'",
		`script-src ${script}`,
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
}

/**
 * Rewrites the `/*` block of a `_headers` file to carry `policy`, and returns the new text. It
 * replaces that block's own `Content-Security-Policy` line rather than adding a second `/*`
 * block: Pages drops a path declared twice, and every header in both blocks with it.
 */
export function withPolicy(headers: string, policy: string): string {
	const lines = headers.split(/\r?\n/);
	const start = lines.findIndex((line) => line.trim() === "/*");
	if (start < 0)
		throw new Error("_headers has no /* block to carry the policy");
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (line.trim() === "" || line.startsWith("#")) break;
		if (!/^\s/.test(line)) {
			end = i;
			break;
		}
	}
	const block = lines.slice(start, end);
	const policyLine = `  Content-Security-Policy: ${policy}`;
	const at = block.findIndex((line) =>
		/^\s*Content-Security-Policy:/i.test(line),
	);
	if (at < 0) block.push(policyLine);
	else block[at] = policyLine;
	return [...lines.slice(0, start), ...block, ...lines.slice(end)].join("\n");
}
