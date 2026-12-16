import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createLibraryStore } from "../src/lib/library/store.ts";
import {
	loadReaderSettings,
	READER_PREFS_KEY,
} from "../src/lib/reader/prefs.ts";
import { DEFAULT_READER_SETTINGS } from "../src/lib/reader/settings.ts";
import {
	recordReaderSettings,
	syncedChanges,
	takeSyncedSettings,
	withSyncedSettings,
} from "../src/lib/reader/synced-settings.ts";

// Ticket 55: the reading preferences sync (ticket 49). The reader keeps its settings on the
// device; each synced one the reader changes is also a Library setting with its own change
// time, and what Sync brings back is laid over the device's settings.

const memoryStorage = () => {
	const items = new Map<string, string>();
	return {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
	};
};

let dbCount = 0;
const freshStore = (now = () => 1_000) =>
	createLibraryStore({ name: `reader-settings-${++dbCount}`, now });

describe("syncedChanges", () => {
	it("lists only the synced settings a change moves", () => {
		const before = { ...DEFAULT_READER_SETTINGS, wpm: 300 };
		expect(
			syncedChanges(before, {
				wpm: 420,
				chunkSize: before.chunkSize,
				bionic: true,
				textSize: 140,
			}),
		).toEqual([
			["wpm", 420],
			["bionic", true],
		]);
	});
});

describe("withSyncedSettings", () => {
	it("lays the synced settings over the device's, each held to its range", () => {
		const device = { ...DEFAULT_READER_SETTINGS, wpm: 300, textSize: 130 };
		const merged = withSyncedSettings(device, {
			wpm: { value: 99_999, changedAt: 5 },
			smartSpeed: { value: true, changedAt: 5 },
			libraryLineHidden: { value: true, changedAt: 5 },
			// Never synced, so never taken, whatever the Library holds.
			textSize: { value: 200, changedAt: 5 },
			chunkSize: { value: "three", changedAt: 5 },
		});
		expect(merged.wpm).toBe(1600);
		expect(merged.smartSpeed).toBe(true);
		expect(merged.textSize).toBe(130);
		expect(merged.chunkSize).toBe(DEFAULT_READER_SETTINGS.chunkSize);
	});
});

describe("the Library side", () => {
	it("records each synced change as a Library setting, and nothing else", async () => {
		const store = freshStore();
		await recordReaderSettings(store, DEFAULT_READER_SETTINGS, {
			wpm: 500,
			textSize: 150,
		});
		expect(await store.settings()).toEqual({
			wpm: { value: 500, changedAt: 1_000 },
		});
	});

	it("takes what Sync brought into the device's settings, and says whether any changed", async () => {
		const store = freshStore();
		const storage = memoryStorage();
		storage.setItem(
			READER_PREFS_KEY,
			JSON.stringify({ ...DEFAULT_READER_SETTINGS, wpm: 300, textSize: 130 }),
		);
		await store.setSetting("wpm", 480);
		await store.setSetting("dyslexiaFont", true);
		expect(await takeSyncedSettings(storage, store)).toBe(true);
		const taken = loadReaderSettings(storage);
		expect(taken.wpm).toBe(480);
		expect(taken.dyslexiaFont).toBe(true);
		expect(taken.textSize).toBe(130);
		expect(await takeSyncedSettings(storage, store)).toBe(false);
	});
});
