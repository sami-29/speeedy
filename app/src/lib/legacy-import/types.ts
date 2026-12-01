import type { Document } from "@speeedy/contracts";

/**
 * What the 1.x import takes in: plain data, however it was read. The `speeedy-db` reader is
 * one caller; the pages.dev handoff (#34) is the other, so both go through the same rules.
 * Every field is `unknown` because a record from an old database, or from another origin,
 * is not trusted until it has been checked.
 */
export type LegacyPayload = {
	/** 1.x `SavedDocument` records. */
	documents: unknown[];
	/** The 1.x `UserProfile` record, or null when the database held none. */
	profile: unknown;
	/** The 1.x id kept under `speeedy:last-doc-id` in that origin's localStorage. */
	lastDocumentId: string | null;
};

/** What the parser makes of 1.x text. Injected so the import itself stays free of workers. */
export type ParseLegacyText = (
	text: string,
) => Promise<
	| { ok: true; document: Document; title: string | null; language: string }
	| { ok: false }
>;

export type LegacyImportResult = {
	documents: {
		/** Kept as new Library documents. */
		imported: number;
		/** Already in the Library (same text), left as they were. */
		duplicate: number;
		/** Left out: no readable text, or the Library refused the document. */
		skipped: number;
	};
	/** At least one 1.x reader setting was carried into this device's settings. */
	settingsCarried: boolean;
	/** A minutes goal was carried over as the Daily Goal. */
	dailyGoalCarried: boolean;
	/** `/reader` will open the document the 1.x reader had last. */
	lastDocumentCarried: boolean;
};
