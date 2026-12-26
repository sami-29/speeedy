// Builds 2.0 with the settings in the root `.env.deploy` and uploads it to Pages by direct
// upload. Run as `pnpm deploy:app` from the repository root.
//
//   --without-extensions   deploy a Library that trusts no extension
//   --dry-run              build and check, but upload nothing: no source maps either
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
	deploySettings,
	missingFromPlan,
	originsMissingFrom,
} from "./deploy-settings.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const chunks = join(root, "app/build/_app/immutable");
const PLAN_URL = "https://speeedy.app/api/plan";

function fail(message: string): never {
	console.error(`deploy: ${message}`);
	process.exit(1);
}

const { values: flags } = parseArgs({
	// pnpm passes a `--` through to the script.
	args: process.argv.slice(2).filter((arg) => arg !== "--"),
	options: {
		"without-extensions": { type: "boolean" },
		"dry-run": { type: "boolean" },
	},
});

const file = join(root, ".env.deploy");
if (!existsSync(file)) {
	fail(
		"no .env.deploy. Copy .env.deploy.example to .env.deploy and fill it in.",
	);
}

const settings = deploySettings(readFileSync(file, "utf8"), process.env, {
	withoutExtensions: flags["without-extensions"],
	dryRun: flags["dry-run"],
});
for (const line of settings.report) console.log(`deploy: ${line}`);
if (settings.stop) fail(settings.stop);

function run(command: string): void {
	console.log(`deploy: ${command}`);
	const result = spawnSync(command, {
		cwd: root,
		env: settings.env,
		stdio: "inherit",
		shell: true,
	});
	if (result.status !== 0) fail(`failed: ${command}`);
}

// `deploy:app` never deploys the Worker, so a build that needs a newer one has to wait for it.
const plan: unknown = await fetch(PLAN_URL, {
	signal: AbortSignal.timeout(20_000),
})
	.then((response) => {
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return response.json();
	})
	.catch((error: unknown) =>
		fail(`could not read the live plan from ${PLAN_URL}: ${error}`),
	);
const unknownToWorker = missingFromPlan(plan);
if (unknownToWorker.length > 0) {
	fail(
		`the live Worker does not know ${unknownToWorker.join(", ")}, so this build would put Plus readers on the free plan. Deploy the Worker first: run \`npx wrangler deploy\` in worker/.`,
	);
}
console.log(
	"deploy: the live Worker knows every feature and limit in this build.",
);

run("pnpm --filter @speeedy/app... build");

const built = readdirSync(chunks, { recursive: true, encoding: "utf8" })
	.filter((path) => path.endsWith(".js"))
	.map((path) => readFileSync(join(chunks, path), "utf8"));
const missing = originsMissingFrom(settings.origins, built);
if (missing.length > 0) {
	fail(
		`the build does not hold ${missing.length} of the ${settings.origins.length} extension origins; not uploading.`,
	);
}
console.log(
	`deploy: the build holds all ${settings.origins.length} extension origins.`,
);

if (flags["dry-run"]) {
	console.log("deploy: dry run, nothing uploaded.");
} else {
	run(
		"pnpm --filter @speeedy/worker exec wrangler pages deploy ../app/build --project-name speeedy --branch 2.0",
	);
}
