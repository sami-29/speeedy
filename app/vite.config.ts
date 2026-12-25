import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { changelogStamp } from "./scripts/changelog-stamp.ts";
import { trustedOriginsDefine } from "./scripts/extension-origins.ts";
import { sourcemapPlan } from "./scripts/sourcemaps-plan.ts";
import { staticHeaders } from "./scripts/static-headers.ts";
import { staticRewrites } from "./scripts/static-redirects.ts";
import { handlePrerenderError } from "./src/lib/seo/planned.ts";

// Speeedy's version is the root package's; feedback carries it (src/lib/version.ts).
const { version } = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };
// The changelog's top entry, stamped at build time for the app shell's "new" mark.
const changelog = changelogStamp(
	readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
);

// Which extension origins may send a page to the Library is fixed per build (see
// scripts/extension-origins.ts): a production build trusts none unless SPEEEDY_EXTENSION_ORIGINS
// lists them.
export default defineConfig(({ command }) => ({
	// Only Playwright's build substitutes a fixture for the shipped project list.
	resolve: {
		alias:
			process.env.SPEEEDY_E2E_PROJECTS === "1"
				? {
						"#lib/house-projects.ts": fileURLToPath(
							new URL("./e2e/house-projects.ts", import.meta.url),
						),
					}
				: undefined,
	},
	define: {
		__SPEEEDY_VERSION__: JSON.stringify(version),
		__SPEEEDY_CHANGELOG_STAMP__: JSON.stringify(changelog),
		__SPEEEDY_EXTENSION_ORIGINS__: JSON.stringify(
			trustedOriginsDefine(command, process.env),
		),
	},
	// Module workers, for two reasons. The parser worker loads pdf.js on demand, and only an ES
	// module worker can split that into chunks of its own; the default format would fold all of
	// pdf.js into the worker file, which every visit downloads. The voice worker bundles
	// onnxruntime-web, which starts its WASM threads from its own `import.meta.url`.
	worker: { format: "es" },
	build: {
		// Source maps are built only when `scripts/upload-sourcemaps.ts` will upload and then
		// delete them, so a local or pull-request build never publishes one.
		sourcemap: sourcemapPlan(process.env).buildSourcemap,
	},
	plugins: [
		tailwindcss(),
		// The locale lives in the URL (English has no prefix, a future locale gets `/<lang>/`)
		// and no strategy stores it, because the privacy promise is no storage before sign-in.
		// A unit test guards the strategy list.
		// Keep `strategy` in step with the `paraglide` script in package.json.
		paraglideVitePlugin({
			project: "./project.inlang",
			outdir: "./src/lib/paraglide",
			strategy: ["url", "baseLocale"],
		}),
		sveltekit({
			// Public routes prerender. App routes are prerendered as empty client-only shells
			// (see src/routes/(app)); the fallback serves `/account/*`, which has no fixed list.
			// It must not be called `200.html`: Pages treats a root `200.html` as the answer to
			// every miss and sends it with a 200, so a typo'd address would answer 200 instead of
			// the 404 that `404.html` exists to give it. It sits in a directory because a rewrite
			// destination ending in `.html` is normalised to a clean URL, which would redirect
			// `/account/sign-in` to `/spa` and lose the address the app has to boot with.
			adapter: adapter({ fallback: "shell.html" }),
			// A link to a public page that a later ticket builds must not stop the build.
			prerender: { handleHttpError: handlePrerenderError },
			// Runes mode for our own code only. A global `runes: true` would also force
			// node_modules, so it is set per file here and checked by `pnpm lint`.
			dynamicCompileOptions: ({ filename }) =>
				filename.includes("/node_modules/") ? undefined : { runes: true },
		}),
		// `static/_headers` on the dev and preview servers too, so e2e sees production headers.
		// Preview reads the build's copy, where `scripts/csp-headers.ts` put the script hashes.
		staticHeaders({
			dev: "./static/_headers",
			preview: existsSync("./build/_headers")
				? "./build/_headers"
				: "./static/_headers",
		}),
		// And `_redirects`' rewrites on the preview server, after the headers: `/account/*` gets
		// the fallback shell production serves, whose inline scripts the CSP hashes cover.
		staticRewrites("./build"),
	],
	optimizeDeps: { exclude: ["onnxruntime-web"] },
}));
