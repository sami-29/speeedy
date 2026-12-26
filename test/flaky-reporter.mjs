// A Playwright reporter that adds one line to FLAKY_LOG for each test that failed and then
// passed on its retry. ci-local.mjs sets FLAKY_LOG and prints the list; without it, this
// reporter does nothing.
import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

export default class FlakyReporter {
	onBegin(_config, suite) {
		this.suite = suite;
	}

	onEnd() {
		const log = process.env.FLAKY_LOG;
		if (!log) return;
		for (const test of this.suite.allTests()) {
			if (test.outcome() !== "flaky") continue;
			const file = relative(root, test.location.file).replaceAll("\\", "/");
			// The first three entries are the root, the project and the file.
			const title = test.titlePath().slice(3).join(" > ");
			appendFileSync(log, `${file}:${test.location.line} ${title}\n`);
		}
	}

	printsToStdio() {
		return false;
	}
}
