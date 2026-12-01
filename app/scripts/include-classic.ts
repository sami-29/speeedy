// Runs before `vite build`: node scripts/include-classic.ts
//
// Puts Speeedy Classic (the `classic` package, 1.x under the base path /classic/) into the
// static folder, so the site serves it at /classic/ on the same origin. It builds Classic
// first when its build is missing or older than its sources: `pnpm -r build` has built it
// already (the app depends on it), and a run of the app alone (the e2e run) has not.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLASSIC_STATIC_DIRECTORY, classicNeedsBuild } from "./classic-plan.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const classic = join(root, "classic");
const dist = join(classic, "dist");
const target = fileURLToPath(
	new URL(`../${CLASSIC_STATIC_DIRECTORY}`, import.meta.url),
);

/** The newest modification time under a path, or 0 when it does not exist. */
function newest(path: string): number {
	if (!existsSync(path)) return 0;
	const stat = statSync(path);
	if (!stat.isDirectory()) return stat.mtimeMs;
	return Math.max(
		stat.mtimeMs,
		...readdirSync(path).map((name) => newest(join(path, name))),
	);
}

// Classic is built from its own files, and from the contracts package it imports.
const sourcesChangedAt = Math.max(
	...[
		join(classic, "src"),
		join(classic, "public"),
		join(classic, "index.html"),
		join(classic, "vite.config.ts"),
		join(classic, "package.json"),
		join(root, "packages/contracts/src"),
	].map(newest),
);
const index = join(dist, "index.html");
const builtAt = existsSync(index) ? statSync(index).mtimeMs : undefined;

if (classicNeedsBuild(builtAt, sourcesChangedAt)) {
	console.log("classic: building (missing or older than its sources)");
	// `shell` so that pnpm's .cmd shim runs on Windows.
	const build = spawnSync("pnpm", ["--filter", "@speeedy/classic", "build"], {
		cwd: root,
		stdio: "inherit",
		shell: true,
	});
	if (build.status !== 0) {
		console.error("classic: the build failed");
		process.exit(build.status ?? 1);
	}
}

rmSync(target, { recursive: true, force: true });
cpSync(dist, target, { recursive: true });
console.log(`classic: copied ${dist} to ${target}`);
