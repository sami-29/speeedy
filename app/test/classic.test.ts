import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	CLASSIC_STATIC_DIRECTORY,
	classicNeedsBuild,
} from "../scripts/classic-plan.ts";
import { sourcemapPlan } from "../scripts/sourcemaps-plan.ts";
import { headersFor, parseHeaders } from "../scripts/static-headers.ts";
import { precacheList } from "../src/lib/pwa/precache.ts";

// These read whole source trees, which takes over 5 s on a busy disk.
vi.setConfig({ testTimeout: 60_000 });

const root = join(import.meta.dirname, "../..");
const classic = join(root, "classic");
const read = (path: string) => readFileSync(path, "utf8");

describe("Classic is not indexed", () => {
	const rules = parseHeaders(read(join(root, "app/static/_headers")));
	const at = (path: string) => headersFor(rules, path);

	it("sends noindex for the page and everything under it", () => {
		for (const path of [
			"/classic",
			"/classic/",
			"/classic/index.html",
			"/classic/assets/index-abc.js",
		]) {
			expect(at(path)["X-Robots-Tag"], path).toBe("noindex");
		}
	});

	it("says noindex in the page itself, for a crawler that ignores headers", () => {
		const page = read(join(classic, "index.html"));
		expect(page).toMatch(/<meta\s+name="robots"\s+content="noindex"\s*\/?>/);
	});

	it("does not point search engines at 2.0's front door as its canonical page", () => {
		expect(read(join(classic, "index.html"))).not.toMatch(/rel="canonical"/);
	});

	it("ships no robots.txt or sitemap of its own: the site's are the only ones", () => {
		const names = readdirSync(join(classic, "public"));
		for (const name of ["robots.txt", "sitemap.xml"])
			expect(names).not.toContain(name);
	});
});

describe("Classic builds under /classic/", () => {
	it("has /classic/ as its base path", async () => {
		const { CLASSIC_BASE, default: config } = await import(
			"../../classic/vite.config.ts"
		);
		expect(CLASSIC_BASE).toBe("/classic/");
		expect(config.base).toBe("/classic/");
	});

	it("keeps its installed app, its start page and its icons under the base", () => {
		const manifest = JSON.parse(
			read(join(classic, "public/manifest.webmanifest")),
		) as {
			id: string;
			start_url: string;
			scope: string;
			icons: { src: string }[];
		};
		expect(manifest.start_url).toBe("/classic/");
		expect(manifest.scope).toBe("/classic/");
		expect(manifest.id).toBe("/classic/");
		for (const icon of manifest.icons) expect(icon.src).toMatch(/^\/classic\//);
	});

	it("is copied into the site from the static folder of the app", () => {
		expect(CLASSIC_STATIC_DIRECTORY).toBe("static/classic");
	});

	it("builds again only when the build is missing or older than its sources", () => {
		expect(classicNeedsBuild(undefined, 100)).toBe(true);
		expect(classicNeedsBuild(50, 100)).toBe(true);
		expect(classicNeedsBuild(100, 100)).toBe(false);
		expect(classicNeedsBuild(150, 100)).toBe(false);
	});
});

describe("Classic and 2.0 share an origin and keep apart", () => {
	function sources(dir: string, pattern: RegExp): string[] {
		return readdirSync(dir).flatMap((entry) => {
			const path = join(dir, entry);
			if (relative(root, path).includes("paraglide")) return [];
			if (statSync(path).isDirectory()) return sources(path, pattern);
			return pattern.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
		});
	}

	/** A name declared as a key, database or cache, or passed to a storage call. */
	function namesIn(dirs: string[], pattern: RegExp): string[] {
		const declared =
			/(?:_KEY|DB_NAME|CACHE|CACHE_NAME|PREFIX)\s*=\s*["'`]([^"'`]+)["'`]/g;
		const used = /(?:getItem|setItem|removeItem)\(\s*["'`]([^"'`]+)["'`]/g;
		const found = new Set<string>();
		for (const dir of dirs) {
			for (const path of sources(dir, pattern)) {
				const text = read(path);
				for (const [, key] of text.matchAll(declared)) found.add(key);
				for (const [, key] of text.matchAll(used)) found.add(key);
			}
		}
		return [...found].sort();
	}

	/**
	 * Everything 1.x keeps in the browser, found by name in its own source. A record key inside
	 * its database (`user-profile`) is not a name in the origin's storage, so it is left out.
	 */
	const classicKeys = () =>
		namesIn([join(classic, "src")], /\.ts$/).filter((name) =>
			name.startsWith("speeedy"),
		);

	/** Every key, database and cache name 2.0 declares for itself. */
	const appKeys = () =>
		namesIn(
			[
				join(root, "app/src"),
				join(root, "packages/contracts/src"),
				join(root, "packages/kokoro/src"),
			],
			/\.(ts|svelte|html)$/,
		);

	it("keeps exactly these keys, and the 1.x database", () => {
		expect(classicKeys()).toEqual([
			"speeedy-db",
			"speeedy:last-doc-id",
			"speeedy:pomodoro-state",
			"speeedy:profile-tab",
			"speeedy:recent-minimized",
			"speeedy:welcome-dismissed",
		]);
	});

	it("clashes with nothing 2.0 stores, in localStorage, sessionStorage, IndexedDB or Cache Storage", () => {
		const app = new Set(appKeys());
		// The scan finds 2.0's own names, or it would prove nothing.
		for (const own of ["speeedy.theme", "speeedy.reader", "speeedy-library"])
			expect(app, own).toContain(own);
		for (const key of classicKeys()) {
			// 2.0 reads 1.x's database and last-document key and never writes them
			// (src/lib/legacy-import/read.ts), so they are the one name both know.
			if (key === "speeedy-db" || key === "speeedy:last-doc-id") continue;
			expect(app.has(key), key).toBe(false);
		}
	});

	it("scopes 1.x's service worker by its path, with no scope of its own to override", () => {
		// 1.x registers /classic/sw.js with scope /classic/ (vite-plugin-pwa derives both from
		// the base). 2.0's worker, at /, keeps every other page. The e2e spec checks the
		// registration in a browser.
		const config = read(join(classic, "vite.config.ts"));
		expect(config).toMatch(/base:\s*CLASSIC_BASE/);
		expect(config).not.toMatch(/scope:/);
	});
});

describe("the site's service worker and Classic", () => {
	it("never precaches a file of Classic, whatever the static folder holds", () => {
		const list = precacheList({
			immutable: ["/_app/immutable/entry/app.abc.js"],
			assets: [
				"/classic/index.html",
				"/classic/sw.js",
				"/classic/assets/index-abc.js",
				"/classic/favicon.svg",
				"/classic/icon-192.png",
				"/classic/manifest.webmanifest",
				"/favicon.svg",
			],
			prerendered: ["/", "/reader"],
		});
		expect(list.filter((path) => path.startsWith("/classic"))).toEqual([]);
		expect(list).toContain("/favicon.svg");
	});
});

describe("source maps and Classic", () => {
	it("leaves Classic out of PostHog's inject step, so the frozen bundles stay as built", () => {
		const plan = sourcemapPlan({
			POSTHOG_CLI_API_KEY: "k",
			POSTHOG_CLI_PROJECT_ID: "1",
		});
		expect(plan.run).toBe(true);
		if (!plan.run) return;
		const inject = plan.commands.find((c) => c[2] === "inject") ?? [];
		const at = inject.indexOf("--exclude");
		expect(at).toBeGreaterThan(-1);
		expect(inject[at + 1]).toBe("**/classic/**");
	});
});
