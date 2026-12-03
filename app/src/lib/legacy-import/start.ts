import { deviceStorage } from "../device-storage.ts";
import type { RunMode, RunOutcome } from "./run.ts";
import { loadLegacyState } from "./state.ts";

let started: Promise<RunOutcome | undefined> | undefined;
let rerunning: Promise<RunOutcome | undefined> | undefined;

async function runOnDevice(mode: RunMode): Promise<RunOutcome | undefined> {
	try {
		if (typeof indexedDB === "undefined") return undefined;
		const storage = deviceStorage();
		if (mode === "first-load" && loadLegacyState(storage).checked)
			return undefined;
		const [{ runLegacyImport }, { parseLegacyText }, { library }] =
			await Promise.all([
				import("./run.ts"),
				import("./parse.ts"),
				import("../library/instance.ts"),
			]);
		return await runLegacyImport(
			{
				indexedDB,
				storage,
				library: library(),
				parse: parseLegacyText,
			},
			mode,
		);
	} catch {
		return undefined;
	}
}

/**
 * Run the 1.x import once for this page, on the first 2.0 load of a device. Cheap when it
 * has already run: the parser and the Library load only when there is something to check.
 * Pages that read the Library or the saved settings await it first. It never throws: an
 * import that cannot finish leaves the first-load check open and tries again next load.
 */
export function startLegacyImport(): Promise<RunOutcome | undefined> {
	started ??= rerunning ?? runOnDevice("first-load");
	return started;
}

/**
 * The carry-over as one callable step, for the deploy that retires Classic: it reads 1.x
 * again, after the first-load import too, and adds what the Library lacks. Like the first
 * import it never throws and never writes `speeedy-db`.
 */
export function rerunLegacyImport(): Promise<RunOutcome | undefined> {
	rerunning ??= Promise.resolve(started)
		.then(() => runOnDevice("rerun"))
		.finally(() => {
			rerunning = undefined;
		});
	return rerunning;
}
