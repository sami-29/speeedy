import { deviceStorage } from "../device-storage.ts";
import type { RunOutcome } from "./run.ts";
import { loadLegacyState } from "./state.ts";

let started: Promise<RunOutcome | undefined> | undefined;

/**
 * Run the 1.x import once for this page, on the first 2.0 load of a device. Cheap when it
 * has already run: the parser and the Library load only when there is something to check.
 * Pages that read the Library or the saved settings await it first. It never throws: an
 * import that cannot finish leaves the Library as it was and tries again next load.
 */
export function startLegacyImport(): Promise<RunOutcome | undefined> {
	started ??= (async () => {
		if (typeof indexedDB === "undefined") return undefined;
		const storage = deviceStorage();
		if (loadLegacyState(storage).checked) return undefined;
		const [{ runLegacyImport }, { parseLegacyText }, { library }] =
			await Promise.all([
				import("./run.ts"),
				import("./parse.ts"),
				import("../library/instance.ts"),
			]);
		return runLegacyImport({
			indexedDB,
			storage,
			library: library(),
			parse: parseLegacyText,
		});
	})().catch(() => undefined);
	return started;
}
