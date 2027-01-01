import { describe, expect, it } from "vitest";
import { LISTEN_PREFS_KEY } from "../src/lib/reader/listen/prefs.ts";
import {
	loadSentenceOnly,
	rememberSentenceOnly,
	SENTENCE_ONLY_KEY,
	SENTENCE_ONLY_LIMIT,
} from "../src/lib/reader/listen/sentence-only.ts";

function memory(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value);
		},
		data,
	};
}

describe("the voices this device knows to report sentences only", () => {
	it("knows none at first, or when the store is out of reach", () => {
		expect(loadSentenceOnly(memory())).toEqual([]);
		expect(loadSentenceOnly(undefined)).toEqual([]);
	});

	it("remembers a browser voice, and forgets it once it reports a word", () => {
		const storage = memory();
		rememberSentenceOnly(storage, "Google US English", false);
		expect(loadSentenceOnly(storage)).toEqual(["Google US English"]);
		rememberSentenceOnly(storage, "Google US English", true);
		expect(loadSentenceOnly(storage)).toEqual([]);
	});

	it("never remembers Speeedy's own voices, which always report words, nor the nameless default", () => {
		const storage = memory();
		rememberSentenceOnly(storage, "speeedy:server/af_heart", false);
		rememberSentenceOnly(storage, "speeedy:kokoro/af_msa", false);
		rememberSentenceOnly(storage, "speeedy:sample/af_heart", false);
		rememberSentenceOnly(storage, "", false);
		expect(storage.data.size).toBe(0);
	});

	it("keeps its own key, apart from the preferences", () => {
		const storage = memory();
		rememberSentenceOnly(storage, "a", false);
		expect([...storage.data.keys()]).toEqual([SENTENCE_ONLY_KEY]);
		expect(SENTENCE_ONLY_KEY).not.toBe(LISTEN_PREFS_KEY);
	});

	it("keeps the latest voices up to its limit", () => {
		const storage = memory();
		for (let i = 0; i < SENTENCE_ONLY_LIMIT + 5; i++) {
			rememberSentenceOnly(storage, `voice ${i}`, false);
		}
		const kept = loadSentenceOnly(storage);
		expect(kept).toHaveLength(SENTENCE_ONLY_LIMIT);
		expect(kept).toContain(`voice ${SENTENCE_ONLY_LIMIT + 4}`);
		expect(kept).not.toContain("voice 0");
	});

	it("does not keep a voice twice", () => {
		const storage = memory();
		rememberSentenceOnly(storage, "a", false);
		rememberSentenceOnly(storage, "b", false);
		rememberSentenceOnly(storage, "a", false);
		expect(loadSentenceOnly(storage)).toEqual(["b", "a"]);
	});

	it("reads a damaged list as what it can use", () => {
		expect(
			loadSentenceOnly(memory({ [SENTENCE_ONLY_KEY]: "{not json" })),
		).toEqual([]);
		expect(
			loadSentenceOnly(
				memory({
					[SENTENCE_ONLY_KEY]: JSON.stringify([
						"a",
						4,
						"",
						"speeedy:server/x",
						"a",
					]),
				}),
			),
		).toEqual(["a"]);
	});

	it("writes nothing when nothing changes", () => {
		const storage = memory();
		let writes = 0;
		const counted = {
			getItem: storage.getItem,
			setItem: (key: string, value: string) => {
				writes++;
				storage.setItem(key, value);
			},
		};
		rememberSentenceOnly(counted, "a", true);
		expect(writes).toBe(0);
	});
});
