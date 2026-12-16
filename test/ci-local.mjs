// The full suite, run by `pnpm ci:local` before a push to an integration branch: what GitHub's
// one quick job runs (.github/workflows/ci.yml), plus the build, the Worker, the voice server
// and e2e. It stops at the first step that fails and exits with that step's code.
//
// It needs uv (https://docs.astral.sh/uv/). The first run downloads Chromium, the voice
// server's Python packages and about 350 MB of Kokoro weights. With Docker, it also builds
// FFmpeg and PyAV in a Linux container, for the licence check.
import { spawnSync } from "node:child_process";

const voice = "uv --directory voice-server";

const steps = [
	"pnpm lint",
	"pnpm typecheck",
	"pnpm build",
	"pnpm --filter @speeedy/kokoro fetch:assets",
	"pnpm test:unit",
	"pnpm test:worker",
	`${voice} sync --frozen`,
	// The GPL licence check, over what the Modal image installs: it builds that image's steps
	// in a Linux container, and is skipped without Docker. The packages synced above are not
	// what it reads: PyAV's own wheel there carries a GPL FFmpeg.
	`${voice} run --no-sync python scripts/image_licences.py`,
	`${voice} run --no-sync ruff check .`,
	`${voice} run --no-sync ruff format --check .`,
	`${voice} run --no-sync python -m speeedy_voice.assets`,
	`${voice} run --no-sync pytest`,
	"pnpm --filter @speeedy/app exec playwright install chromium",
	// More workers than this run out of time in fixture teardown on a 16-thread machine, and so
	// does recording a trace on every first attempt: the trace is kept for the retry only.
	"pnpm e2e --workers=4 --trace=on-first-retry",
];

// CI makes Playwright retry a failed test once, refuse `test.only`, and start its own server
// instead of testing one another checkout left running.
const env = { ...process.env, CI: "true", REQUIRE_KOKORO_ASSETS: "1" };

const minutes = (since) => `${((Date.now() - since) / 60_000).toFixed(1)} min`;
const start = Date.now();

for (const step of steps) {
	console.log(`\nci:local: ${step}`);
	const began = Date.now();
	const { status } = spawnSync(step, { env, shell: true, stdio: "inherit" });
	if (status !== 0) {
		console.error(`\nci:local: FAILED at \`${step}\` after ${minutes(start)}`);
		process.exit(status ?? 1);
	}
	console.log(`ci:local: passed in ${minutes(began)}`);
}

console.log(
	`\nci:local: all ${steps.length} steps passed in ${minutes(start)}`,
);
