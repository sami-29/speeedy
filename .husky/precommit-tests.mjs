#!/usr/bin/env node
// Runs the unit suites for the workspace packages this commit touches, instead of all of them.
// A footer string in `app/` costs one suite; a change to a shared package, the root config or a
// root test falls back to the whole thing, because it can affect every consumer.
// CI runs lint, typecheck, every unit suite, the Worker tests and e2e on each push to main and
// 2.0 (.github/workflows/ci.yml), so this hook only needs to catch what it can catch cheaply.
import { execSync } from "node:child_process";

// Leaf packages, each answerable for its own tests. A new workspace package belongs here; until
// it is added, a change inside it falls back to the full suite.
const SCOPED = new Map([
	["app/", "pnpm --filter @speeedy/app run test:unit"],
	["classic/", "pnpm --filter @speeedy/classic run test:unit"],
	["extension/", "pnpm --filter @speeedy/extension run test:unit"],
	["worker/", "pnpm --filter @speeedy/worker run test"],
	// voice-server's own tests are Python; its TypeScript words live in the root workspace run.
	["voice-server/", "pnpm test:workspace"],
	["twa/", null],
]);

const FULL = "pnpm test:unit";

/** Prose, hooks and CI config cannot fail a unit test, so they never start a suite. */
const cannotFailTests = (path) =>
	/^(docs|\.husky|\.github|\.planning|\.scratch|\.impeccable|\.vscode)\//.test(
		path,
	) || /\.(md|txt)$/i.test(path);

function stagedFiles() {
	const out = execSync("git diff --cached --name-only --diff-filter=ACMR -z", {
		encoding: "utf8",
	});
	return out.split("\0").filter(Boolean);
}

const code = stagedFiles().filter((path) => !cannotFailTests(path));

if (code.length === 0) {
	console.log("pre-commit: no code here, no suite to run.");
	process.exit(0);
}

const suites = new Set();
for (const path of code) {
	const owner = [...SCOPED.keys()].find((dir) => path.startsWith(dir));
	if (owner === undefined) {
		console.log(
			`pre-commit: ${path} is outside a leaf package, so the full suite runs.`,
		);
		suites.clear();
		suites.add(FULL);
		break;
	}
	const command = SCOPED.get(owner);
	if (command !== null) suites.add(command);
}

if (suites.size === 0) {
	console.log("pre-commit: nothing here has tests to run.");
	process.exit(0);
}

for (const command of suites) {
	console.log(`pre-commit: ${command}`);
	try {
		execSync(command, { stdio: "inherit" });
	} catch {
		process.exit(1);
	}
}
