// Follows the build's `_redirects` (Cloudflare Pages' format) on `vite preview`, for its 200
// rewrites only, so e2e loads the HTML production serves. On Pages `/account/*` gets the
// fallback shell, whose inline scripts `scripts/csp-headers.ts` hashed into `_headers`. Without
// this, SvelteKit's preview renders those pages itself, with a base path computed from the
// URL's depth: an inline script no hash covers, which the CSP then blocks.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

export type RedirectRule = { from: string; to: string; status: number };

/** Parse `_redirects`: `source destination [status]` per line, `#` for comments. */
export function parseRedirects(text: string): RedirectRule[] {
	const rules: RedirectRule[] = [];
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const [from, to, status = "302"] = trimmed.split(/\s+/);
		if (!from || !to) continue;
		rules.push({ from, to, status: Number(status) });
	}
	return rules;
}

const escapeRegExp = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** The page a 200 rewrite serves for this path, or undefined when none matches. */
export function rewriteFor(
	rules: readonly RedirectRule[],
	path: string,
): string | undefined {
	for (const rule of rules) {
		if (rule.status !== 200) continue;
		const source = rule.from.split("*").map(escapeRegExp).join(".*");
		if (new RegExp(`^${source}$`).test(path)) return rule.to;
	}
	return undefined;
}

/** The build files a clean URL can be, in the order Pages tries them. */
export function builtPage(target: string): string[] {
	const name = target.replace(/^\/+|\/+$/g, "");
	return name ? [`${name}.html`, `${name}/index.html`] : ["index.html"];
}

/** Serve the build's 200 rewrites from `vite preview`. */
export function staticRewrites(build: string): Plugin {
	return {
		name: "speeedy-static-rewrites",
		configurePreviewServer(server) {
			const file = join(build, "_redirects");
			if (!existsSync(file)) return;
			const rules = parseRedirects(readFileSync(file, "utf8"));
			server.middlewares.use((req, res, next) => {
				if (req.method !== "GET" && req.method !== "HEAD") return next();
				const path = decodeURI((req.url ?? "/").split(/[?#]/)[0] ?? "/");
				const target = rewriteFor(rules, path);
				const page = target
					? builtPage(target)
							.map((name) => join(build, name))
							.find((each) => existsSync(each))
					: undefined;
				if (!page) return next();
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				res.end(req.method === "HEAD" ? undefined : readFileSync(page));
			});
		},
	};
}
