import type { Document } from "@speeedy/contracts";
import { afterEach } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { buildAchievements } from "../src/lib/stats/achievements.ts";

/**
 * Library stores that stand for devices, each in a database of its own, all closed after each
 * test. The caller passes the stores' clock, because the backup tests set a still clock by
 * hand while the restore-language tests need one that moves on every write.
 */
export function libraryDevices(prefix: string, now: () => number) {
	let counter = 0;
	let ids = 0;
	const stores: LibraryStore[] = [];
	afterEach(() => {
		for (const each of stores.splice(0)) each.close();
	});
	/** A database name no other store in the file has used. */
	const freshName = (label: string) =>
		`${LIBRARY_DB_NAME}-${prefix}-${label}-${++counter}`;
	/** Opens database `name`; the store's new IDs start with `label`. */
	const openAs = (name: string, label: string): LibraryStore => {
		const store = createLibraryStore({
			name,
			now,
			newId: () => `${label}-${++ids}`,
		});
		stores.push(store);
		return store;
	};
	return {
		freshName,
		openAs,
		device: (label: string) => openAs(freshName(label), label),
	};
}

export const doc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

/** The achievements a store's Library gives, read in `timeZone` (UTC unless named). */
export const achievementsOf = async (store: LibraryStore, timeZone = "UTC") =>
	buildAchievements({
		sessions: await store.sessions(),
		trainingResults: await store.trainingResults(),
		documents: await store.list(),
		goalChanges: await store.dailyGoalChanges(),
		timeZone,
	});
