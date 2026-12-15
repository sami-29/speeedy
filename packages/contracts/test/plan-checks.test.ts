// A direct plan check ("is this Plus?") outside the plans module fails this test. Code asks
// hasFeature(account, feature) or limit(account, name) instead.
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PLAN = "(?:free|plus)";
const QUOTE = "[\"'`]";

/** Matches `plan === 'plus'`, `'plus' !== x.plan`, `case "plus":` and `isPlus(...)`. */
const DIRECT_PLAN_CHECK = new RegExp(
	[
		`[!=]==?\\s*${QUOTE}${PLAN}${QUOTE}`,
		`${QUOTE}${PLAN}${QUOTE}\\s*[!=]==?`,
		`case\\s+${QUOTE}${PLAN}${QUOTE}\\s*:`,
		"\\bis(?:Plus|Free)\\w*",
	].join("|"),
);

// Only the plans module, and the tests that name plans on purpose, may.
const ALLOWED = new Set([
	join("packages", "contracts", "src", "plans.ts"),
	join("packages", "contracts", "test", "plans.test.ts"),
	join("packages", "contracts", "test", "plans-client.test.ts"),
	join("packages", "contracts", "test", "plan-checks.test.ts"),
	join("worker", "test", "plan.test.ts"),
]);
// Build output is third-party code too: the minified pdf.js has an `isFreeText` helper.
const SKIPPED_DIRS = new Set([
	"node_modules",
	"dist",
	".git",
	".wrangler",
	".svelte-kit",
	".venv",
	"build",
]);
const SOURCE = /\.(?:ts|tsx|js|jsx|mjs|svelte|html)$/;

// Links are skipped: what one points at is not this tree's source, and following one into
// a place that refuses it throws (EPERM on Windows).
function* sourceFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIPPED_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* sourceFiles(path);
		else if (SOURCE.test(entry.name)) yield path;
	}
}

describe("the direct plan check detector", () => {
	it("flags the checks it exists to catch", () => {
		for (const code of [
			"if (plan === 'plus') {",
			'if (account.plan !== "free")',
			"if ('plus' == plan)",
			'switch (x) { case "plus": break }',
			"if (isPlus(account))",
			"if (user.isPlusUser)",
		]) {
			assert.ok(DIRECT_PLAN_CHECK.test(code), code);
		}
	});

	it("leaves feature and limit checks alone", () => {
		for (const code of [
			'if (hasFeature(account, "sync")) {',
			'const cap = limit(account, "syncBytes");',
			'const label = "Plus";',
		]) {
			assert.equal(DIRECT_PLAN_CHECK.test(code), false, code);
		}
	});
});

describe("the source walker", () => {
	it("does not follow links", () => {
		const dir = mkdtempSync(join(tmpdir(), "plan-checks-"));
		try {
			const tree = join(dir, "tree");
			const elsewhere = join(dir, "elsewhere");
			mkdirSync(tree);
			mkdirSync(elsewhere);
			writeFileSync(join(tree, "own.ts"), "");
			writeFileSync(join(elsewhere, "linked.ts"), "");
			// A junction needs no privilege on Windows; other systems ignore the type.
			symlinkSync(elsewhere, join(tree, "link"), "junction");
			assert.deepEqual([...sourceFiles(tree)], [join(tree, "own.ts")]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("source outside the plans module", () => {
	// It reads every source file in the repo, which on a cold Windows disk takes longer than the
	// default 5 s.
	it("never checks the plan directly", { timeout: 30_000 }, () => {
		const offenders: string[] = [];
		for (const file of sourceFiles(root)) {
			const rel = relative(root, file);
			if (ALLOWED.has(rel)) continue;
			readFileSync(file, "utf8")
				.split("\n")
				.forEach((line, index) => {
					if (DIRECT_PLAN_CHECK.test(line))
						offenders.push(`${rel}:${index + 1}: ${line.trim()}`);
				});
		}
		assert.deepEqual(offenders, []);
	});
});
