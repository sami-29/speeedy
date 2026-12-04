import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
	LIBRARY_PREFS_KEY,
	loadLibraryPrefs,
	saveLibraryView,
	takeDyslexiaOffer,
	turnOnDyslexiaFont,
} from "../src/lib/library/library-prefs.ts";
import {
	cardAction,
	latestDocument,
	wordCount,
} from "../src/lib/library/recent.ts";
import { DEMO_SAMPLE, SAMPLES } from "../src/lib/library/samples.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
} from "../src/lib/library/store.ts";
import { leaveNotice, takeNotice } from "../src/lib/reader/handoff.ts";
import {
	loadReaderSettings,
	READER_PREFS_KEY,
} from "../src/lib/reader/prefs.ts";
import { memoryStorage } from "./fake-audio.ts";

const sample = SAMPLES[0];
if (!sample) throw new Error("no sample shipped");

describe("the Library's saved choices", () => {
	it("start as cards, with the dyslexia line not yet offered", () => {
		expect(loadLibraryPrefs(memoryStorage())).toEqual({
			view: "cards",
			dyslexiaOffered: false,
		});
		expect(loadLibraryPrefs(undefined)).toEqual({
			view: "cards",
			dyslexiaOffered: false,
		});
	});

	it("remember cards or table", () => {
		const storage = memoryStorage();
		saveLibraryView(storage, "table");
		expect(loadLibraryPrefs(storage).view).toBe("table");
		saveLibraryView(storage, "cards");
		expect(loadLibraryPrefs(storage).view).toBe("cards");
	});

	it("read damaged values as the defaults", () => {
		const storage = memoryStorage();
		storage.setItem(LIBRARY_PREFS_KEY, '{"view":"grid","dyslexiaOffered":7}');
		expect(loadLibraryPrefs(storage)).toEqual({
			view: "cards",
			dyslexiaOffered: false,
		});
		storage.setItem(LIBRARY_PREFS_KEY, "{");
		expect(loadLibraryPrefs(storage).view).toBe("cards");
	});
});

describe("the dyslexia-font line", () => {
	it("is offered once, on a first visit with an empty Library", () => {
		const storage = memoryStorage();
		expect(takeDyslexiaOffer(storage, { empty: true })).toBe(true);
		expect(takeDyslexiaOffer(storage, { empty: true })).toBe(false);
	});

	it("is not offered when the first visit finds documents, then or later", () => {
		const storage = memoryStorage();
		expect(takeDyslexiaOffer(storage, { empty: false })).toBe(false);
		expect(takeDyslexiaOffer(storage, { empty: true })).toBe(false);
	});

	it("is not offered to a reader who already has the font on", () => {
		const storage = memoryStorage();
		storage.setItem(READER_PREFS_KEY, '{"dyslexiaFont":true}');
		expect(takeDyslexiaOffer(storage, { empty: true })).toBe(false);
	});

	it("is not offered where nothing can be saved", () => {
		expect(takeDyslexiaOffer(undefined, { empty: true })).toBe(false);
	});

	it("keeps the view the reader chose when it marks the offer", () => {
		const storage = memoryStorage();
		saveLibraryView(storage, "table");
		takeDyslexiaOffer(storage, { empty: true });
		expect(loadLibraryPrefs(storage)).toEqual({
			view: "table",
			dyslexiaOffered: true,
		});
	});

	it("turns the font on and leaves every other setting", () => {
		const storage = memoryStorage();
		storage.setItem(READER_PREFS_KEY, '{"wpm":420}');
		turnOnDyslexiaFont(storage);
		const settings = loadReaderSettings(storage);
		expect(settings.dyslexiaFont).toBe(true);
		expect(settings.wpm).toBe(420);
	});
});

describe("a Recent card", () => {
	it("offers Start, Resume with the share read, or Read again", () => {
		expect(cardAction(0)).toEqual({ kind: "start" });
		expect(cardAction(0.424)).toEqual({ kind: "resume", percent: 42 });
		expect(cardAction(1)).toEqual({ kind: "again" });
	});

	it("never calls a started text 0% or an unfinished one 100%", () => {
		expect(cardAction(0.0001)).toEqual({ kind: "resume", percent: 1 });
		expect(cardAction(0.9999)).toEqual({ kind: "resume", percent: 99 });
	});

	it("counts the words of a document", () => {
		expect(
			wordCount({
				version: 1,
				blocks: [
					{ kind: "heading", level: 1, text: "Two words", spans: [] },
					{ kind: "paragraph", text: "  and   three more ", spans: [] },
				],
			}),
		).toBe(5);
	});
});

describe("the latest document", () => {
	it("is the one read or added last, or none", async () => {
		let now = 1000;
		const store = createLibraryStore({
			name: `${LIBRARY_DB_NAME}-latest`,
			now: () => now,
		});
		try {
			expect(await latestDocument(store)).toBeNull();
			const first = await store.addDocument({
				document: sample.document,
				title: "First",
				language: "en",
			});
			now = 2000;
			await store.addDocument({
				document: SAMPLES[1]?.document ?? sample.document,
				title: "Second",
				language: "en",
			});
			expect((await latestDocument(store))?.title).toBe("Second");
			now = 3000;
			await store.savePosition(first.meta.id, { block: 1, offset: 0 }, 0.5);
			expect((await latestDocument(store))?.title).toBe("First");
		} finally {
			store.close();
		}
	});
});

describe("the demo", () => {
	it("is the welcome sample", () => {
		expect(DEMO_SAMPLE).toBe(SAMPLES[0]);
		expect(DEMO_SAMPLE.id).toBe("welcome");
	});
});

describe("a notice for the Library", () => {
	it("is taken once", () => {
		expect(takeNotice()).toBeUndefined();
		leaveNotice("That file did not open.");
		expect(takeNotice()).toBe("That file did not open.");
		expect(takeNotice()).toBeUndefined();
	});
});
