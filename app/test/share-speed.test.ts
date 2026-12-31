import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { sharedTextSpeed } from "../src/lib/share/shared-speed.ts";

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

let counter = 0;
let store: LibraryStore;
beforeEach(() => {
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-share-speed-${++counter}`,
	});
});
afterEach(() => store.close());

// The pasted text is parsed as /reader would parse it, so the same words find the same text.
const parse = async (text: string) => (text.trim() === "" ? null : doc(text));

describe("the speed a Share Link offers", () => {
	it("is the Text Speed of the same text in the Library", async () => {
		const { meta } = await store.addDocument({
			document: doc("a text read slowly"),
			title: "Slow",
			language: "en",
		});
		await store.setTextSpeed(meta.id, 180);
		expect(
			await sharedTextSpeed("a text read slowly", { parse, library: store }),
		).toBe(180);
	});

	it("is none for a text the Library does not hold, or one that follows the Usual Speed", async () => {
		await store.addDocument({
			document: doc("a text at the usual speed"),
			title: "Usual",
			language: "en",
		});
		expect(
			await sharedTextSpeed("a text at the usual speed", {
				parse,
				library: store,
			}),
		).toBeNull();
		expect(
			await sharedTextSpeed("something new", { parse, library: store }),
		).toBeNull();
		expect(await sharedTextSpeed("  ", { parse, library: store })).toBeNull();
	});
});
