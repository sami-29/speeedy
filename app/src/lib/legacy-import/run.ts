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

/**
 * The import on a first 2.0 load: once per device, with no prompt. A finished run (found
 * or not) is remembered and never repeats, so a document deleted in 2.0 stays deleted
 * while 1.x data remains. A run that could not finish is not remembered.
 */
export async function runLegacyImport(env: RunEnv): Promise<RunOutcome> {
	const before = loadLegacyState(env.storage);
	if (before.checked) return { outcome: "skipped", state: before };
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
			const state = { ...before, checked: true, found: false };
			saveLegacyState(env.storage, state);
			return { outcome: "absent", state };
		}
		const result = await importLegacy(payload, env);
		const state = {
			checked: true,
			found: true,
			brought: result.documents.imported + result.documents.duplicate,
			dismissed: false,
		};
		saveLegacyState(env.storage, state);
		return { outcome: "imported", state, result };
	} catch {
		return { outcome: "failed", state: before };
	}
}
