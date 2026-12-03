import { type ImportLibrary, importLegacy } from "./import.ts";
import { type LegacyFactory, readLegacyDatabase } from "./read.ts";
import { type LegacyState, loadLegacyState, saveLegacyState } from "./state.ts";
import type { LegacyImportResult, ParseLegacyText } from "./types.ts";

export type RunEnv = {
	indexedDB: LegacyFactory | undefined;
	storage: Pick<Storage, "getItem" | "setItem"> | undefined;
	library: ImportLibrary;
	parse: ParseLegacyText;
	now?: () => number;
};

export type RunOutcome = {
	/**
	 * `skipped`: it ran before. `absent`: no 1.x data. `unsupported`: this browser cannot
	 * list databases. `failed`: reading or importing threw, so the next load tries again.
	 */
	outcome: "skipped" | "absent" | "unsupported" | "failed" | "imported";
	state: LegacyState;
	result?: LegacyImportResult;
};

export type RunMode = "first-load" | "rerun";

/**
 * A completed first-load check is remembered so an ordinary page load doesn't restore
 * documents deleted in 2.0. An explicit rerun reads the current 1.x data and the Library
 * deduplicates it by content hash. An unfinished check can be retried.
 */
export async function runLegacyImport(
	env: RunEnv,
	mode: RunMode = "first-load",
): Promise<RunOutcome> {
	const before = loadLegacyState(env.storage);
	if (mode === "first-load" && before.checked) {
		return { outcome: "skipped", state: before };
	}
	try {
		const read = await readLegacyDatabase(env);
		if (read.status === "unsupported") {
			return { outcome: "unsupported", state: before };
		}
		const payload = read.status === "found" ? read.payload : null;
		// A database with no documents and no profile has nothing to say.
		if (
			!payload ||
			(payload.documents.length === 0 && payload.profile == null)
		) {
			if (before.checked) return { outcome: "absent", state: before };
			const state = { ...before, checked: true, found: false };
			saveLegacyState(env.storage, state);
			return { outcome: "absent", state };
		}
		const result = await importLegacy(payload, env);
		const state = {
			checked: true,
			found: true,
			brought: result.documents.imported + result.documents.duplicate,
			dismissed: loadLegacyState(env.storage).dismissed,
		};
		saveLegacyState(env.storage, state);
		return { outcome: "imported", state, result };
	} catch {
		return { outcome: "failed", state: before };
	}
}
