import { LISTEN_LANGUAGES } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { LANGUAGES } from "../src/lib/library/languages.ts";
import {
	clampRate,
	DEFAULT_PREFS,
	LISTEN_PREFS_KEY,
	loadPrefs,
	RATE_MAX,
	RATE_MIN,
	saveChangedPrefs,
	savePrefs,
	stepRate,
	withRate,
	withView,
	withVoice,
} from "../src/lib/reader/listen/prefs.ts";
import {
	listenChanges,
	takeSyncedListen,
} from "../src/lib/reader/listen/synced-listen.ts";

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

describe("Listen preferences", () => {
	it("start at normal speed with no chosen voice", () => {
		expect(loadPrefs(memory())).toEqual({ rate: 1, voices: {} });
		expect(DEFAULT_PREFS).toEqual({ rate: 1, voices: {} });
	});

	it("come back as they were saved", () => {
		const storage = memory();
		const saved = withVoice(withRate(DEFAULT_PREFS, 1.3), "fr-FR", "fr-voice");
		savePrefs(storage, saved);
		expect(loadPrefs(storage)).toEqual({
			rate: 1.3,
			voices: { fr: "fr-voice" },
		});
	});

	it("keep one voice for each language", () => {
		const prefs = withVoice(
			withVoice(DEFAULT_PREFS, "en-GB", "uk"),
			"en-US",
			"us",
		);
		expect(prefs.voices).toEqual({ en: "us" });
		expect(withVoice(prefs, "en", undefined).voices).toEqual({});
	});

	it("keep the voice choice for an unknown language under one key", () => {
		expect(withVoice(DEFAULT_PREFS, "und", "x").voices).toEqual({ und: "x" });
		expect(withVoice(DEFAULT_PREFS, undefined, "x").voices).toEqual({
			und: "x",
		});
	});

	it("hold the speed between slower than normal and 2.5 times", () => {
		expect(RATE_MIN).toBeLessThan(1);
		expect(RATE_MAX).toBe(2.5);
		expect(clampRate(3)).toBe(2.5);
		expect(clampRate(0.1)).toBe(RATE_MIN);
		expect(clampRate(Number.NaN)).toBe(1);
		expect(clampRate(1.23456)).toBe(1.2);
	});

	it("step the speed a tenth at a time without drifting", () => {
		let rate = 1;
		for (let i = 0; i < 3; i++) rate = stepRate(rate, 1);
		expect(rate).toBe(1.3);
		for (let i = 0; i < 20; i++) rate = stepRate(rate, 1);
		expect(rate).toBe(RATE_MAX);
		for (let i = 0; i < 25; i++) rate = stepRate(rate, -1);
		expect(rate).toBe(RATE_MIN);
	});

	it("fall back to the defaults for storage that is empty, damaged or out of reach", () => {
		expect(loadPrefs(memory({ [LISTEN_PREFS_KEY]: "{not json" }))).toEqual(
			DEFAULT_PREFS,
		);
		expect(loadPrefs(memory({ [LISTEN_PREFS_KEY]: "[1,2]" }))).toEqual(
			DEFAULT_PREFS,
		);
		expect(
			loadPrefs({
				getItem() {
					throw new Error("blocked");
				},
			}),
		).toEqual(DEFAULT_PREFS);
		expect(loadPrefs(undefined)).toEqual(DEFAULT_PREFS);
	});

	it("clamp a speed that was edited by hand and drop voices that are not text", () => {
		const loaded = loadPrefs(
			memory({
				[LISTEN_PREFS_KEY]: JSON.stringify({
					rate: 9,
					voices: { en: "ok", fr: 3, de: null },
				}),
			}),
		);
		expect(loaded).toEqual({ rate: RATE_MAX, voices: { en: "ok" } });
	});

	it("never fail a save, whatever the storage does", () => {
		expect(() =>
			savePrefs(
				{
					setItem() {
						throw new Error("quota");
					},
				},
				DEFAULT_PREFS,
			),
		).not.toThrow();
		expect(() => savePrefs(undefined, DEFAULT_PREFS)).not.toThrow();
	});

	it("store only the speed and voice ids: nothing about the text", () => {
		const storage = memory();
		savePrefs(storage, withVoice(withRate(DEFAULT_PREFS, 1.2), "en", "v"));
		expect(
			Object.keys(JSON.parse(storage.data.get(LISTEN_PREFS_KEY) ?? "{}")),
		).toEqual(["rate", "voices"]);
	});
});

describe("Listen preferences in two tabs", () => {
	it("keep only what this tab changed, over what another tab saved meanwhile", () => {
		const store = memory();
		const opened = { rate: 1, voices: { en: "a" } };
		savePrefs(store, opened);
		// Another tab: a faster speed, and a French voice.
		savePrefs(store, { rate: 1.5, voices: { en: "a", fr: "f" } });
		saveChangedPrefs(store, opened, withView(opened, "word"));
		expect(loadPrefs(store)).toEqual({
			rate: 1.5,
			voices: { en: "a", fr: "f" },
			view: "word",
		});
	});

	it("change one language's voice and leave the others as stored", () => {
		const store = memory();
		const opened = { rate: 1, voices: { en: "a" } };
		savePrefs(store, { rate: 1, voices: { en: "a", fr: "f" }, view: "word" });
		saveChangedPrefs(store, opened, withVoice(opened, "en", "b", 7));
		expect(loadPrefs(store)).toEqual({
			rate: 1,
			voices: { en: "b", fr: "f" },
			englishChosenAt: 7,
			view: "word",
		});
		saveChangedPrefs(
			store,
			{ rate: 1, voices: { en: "b" } },
			{ rate: 1, voices: {} },
		);
		expect(loadPrefs(store).voices).toEqual({ fr: "f" });
	});

	it("write nothing when nothing changed", () => {
		const store = memory();
		const opened = { rate: 1, voices: {} };
		saveChangedPrefs(store, opened, withRate(opened, 1));
		expect(store.data.size).toBe(0);
	});
});

describe("Listen's view", () => {
	it("opens in full text the first time", () => {
		expect(loadPrefs(memory()).view).toBeUndefined();
		expect(DEFAULT_PREFS.view).toBeUndefined();
	});

	it("comes back as the reader left it", () => {
		const storage = memory();
		savePrefs(storage, withView(withRate(DEFAULT_PREFS, 1.4), "word"));
		expect(loadPrefs(storage)).toEqual({ rate: 1.4, voices: {}, view: "word" });
		savePrefs(storage, withView(loadPrefs(storage), "fulltext"));
		expect(loadPrefs(storage).view).toBe("fulltext");
	});

	it("reads anything else as full text", () => {
		const loaded = loadPrefs(
			memory({ [LISTEN_PREFS_KEY]: JSON.stringify({ rate: 1, view: "huge" }) }),
		);
		expect(loaded.view).toBeUndefined();
	});

	it("is never sent by Sync", () => {
		expect(
			listenChanges(DEFAULT_PREFS, withView(DEFAULT_PREFS, "word")),
		).toEqual([]);
	});

	it("survives what Sync brings", async () => {
		const storage = memory();
		savePrefs(storage, withView(DEFAULT_PREFS, "word"));
		const changed = await takeSyncedListen(storage, {
			settings: async () => ({ voiceRate: { value: 1.5, changedAt: 10 } }),
		});
		expect(changed).toBe(true);
		expect(loadPrefs(storage)).toMatchObject({ rate: 1.5, view: "word" });
	});
});

describe("the languages Listen can report", () => {
	it("cover every language a reader can pick for a document", () => {
		for (const code of LANGUAGES) expect(LISTEN_LANGUAGES).toContain(code);
	});
});
