import { localDate } from "@speeedy/engine";
import { LibraryError, type LibraryStore } from "../library/store.ts";
import { documentTitle } from "../library/title.ts";
import { convertPosition } from "./position.ts";
import { applyCarriedSettings, carryLegacyProfile } from "./settings.ts";
import type {
	LegacyImportResult,
	LegacyPayload,
	ParseLegacyText,
} from "./types.ts";

export type ImportLibrary = Pick<
	LibraryStore,
	| "addDocument"
	| "currentId"
	| "setCurrent"
	| "dailyGoalChanges"
	| "setDailyGoal"
>;

export type ImportDeps = {
	library: ImportLibrary;
	storage: Pick<Storage, "getItem" | "setItem"> | undefined;
	parse: ParseLegacyText;
	now?: () => number;
};

type LegacyDocument = {
	id: string;
	title: string;
	text: string;
	savedAt: number | undefined;
	resumeWordIndex: unknown;
	completionPercent: unknown;
};

/** A 1.x `SavedDocument` that has an id and some text. Anything else is not one. */
function readDocument(value: unknown): LegacyDocument | null {
	if (typeof value !== "object" || value === null) return null;
	const row = value as Record<string, unknown>;
	if (typeof row.id !== "string" || row.id === "") return null;
	if (typeof row.text !== "string" || row.text.trim() === "") return null;
	const saved =
		typeof row.savedAt === "string" ? Date.parse(row.savedAt) : Number.NaN;
	return {
		id: row.id,
		title: typeof row.title === "string" ? row.title : "",
		text: row.text,
		savedAt: Number.isNaN(saved) ? undefined : saved,
		resumeWordIndex: row.resumeWordIndex,
		completionPercent: row.completionPercent,
	};
}

/**
 * The 1.x import rules, on plain data. Both callers use it: the reader of `speeedy-db` and
 * the pages.dev handoff. Documents become paragraph blocks and are deduplicated by the
 * Library's own content hash, so running it twice adds nothing, and a document already in
 * the Library is left as it is. Positions are converted, settings and a minutes goal are
 * carried, and the last document is set only when /reader has none open. Sessions, totals
 * and Streaks in the profile are never read, so stats start fresh.
 */
export async function importLegacy(
	payload: LegacyPayload,
	deps: ImportDeps,
): Promise<LegacyImportResult> {
	const { library } = deps;
	const now = deps.now ?? Date.now;
	const result: LegacyImportResult = {
		documents: { imported: 0, duplicate: 0, skipped: 0 },
		settingsCarried: false,
		dailyGoalCarried: false,
		lastDocumentCarried: false,
	};
	/** 1.x id to the id of the Library document that holds its text. */
	const ids = new Map<string, string>();

	for (const raw of payload.documents) {
		const legacy = readDocument(raw);
		if (!legacy) {
			result.documents.skipped++;
			continue;
		}
		const parsed = await deps.parse(legacy.text);
		if (!parsed.ok || parsed.document.blocks.length === 0) {
			result.documents.skipped++;
			continue;
		}
		const at = legacy.savedAt ?? now();
		const converted = convertPosition(
			parsed.document,
			parsed.language,
			legacy.resumeWordIndex,
			legacy.completionPercent,
		);
		try {
			const { meta, duplicate } = await library.addDocument({
				document: parsed.document,
				title:
					legacy.title.trim() || documentTitle(parsed.title, parsed.document),
				language: parsed.language,
				createdAt: at,
				resume:
					converted.basis === "start"
						? undefined
						: {
								position: converted.position,
								progress: converted.progress,
								readAt: at,
							},
			});
			ids.set(legacy.id, meta.id);
			if (duplicate) result.documents.duplicate++;
			else result.documents.imported++;
		} catch (error) {
			if (!(error instanceof LibraryError)) throw error;
			result.documents.skipped++;
		}
	}

	const carried = carryLegacyProfile(payload.profile);
	result.settingsCarried = applyCarriedSettings(carried.settings, deps.storage);

	if (
		carried.dailyGoalMinutes !== undefined &&
		(await library.dailyGoalChanges()).length === 0
	) {
		await library.setDailyGoal({
			minutes: carried.dailyGoalMinutes,
			effectiveDate: localDate(now()),
		});
		result.dailyGoalCarried = true;
	}

	const last =
		payload.lastDocumentId === null
			? undefined
			: ids.get(payload.lastDocumentId);
	if (last !== undefined && (await library.currentId()) === null) {
		await library.setCurrent(last);
		result.lastDocumentCarried = true;
	}
	return result;
}
