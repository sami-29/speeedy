import "fake-indexeddb/auto";
import {
	DOCUMENT_FORMAT_VERSION,
	type Document,
	planSnapshot,
} from "@speeedy/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentMeta } from "../src/lib/library/store.ts";
import type { VoiceLike } from "../src/lib/reader/listen/voices.ts";
import { loadReaderSettings } from "../src/lib/reader/prefs.ts";
import { DEFAULT_READER_SETTINGS } from "../src/lib/reader/settings.ts";
import { editVisit } from "../src/lib/reader/visit-settings.ts";
import { keepSpeed } from "../src/lib/training/course/keep-speed.ts";
import {
	canListen,
	listenVoice,
	type VoiceFacts,
} from "../src/lib/training/course/listen-voice.ts";
import { ownTexts } from "../src/lib/training/course/own-text.ts";
import { KOKORO_VOICE } from "../src/lib/voice/kokoro-speaker.ts";
import { serverVoices } from "../src/lib/voice/server-voices.ts";

const textOf = (words: number): Document => ({
	version: DOCUMENT_FORMAT_VERSION,
	blocks: [
		{ kind: "paragraph", text: "word ".repeat(words).trim(), spans: [] },
	],
});

type Row = {
	meta: Pick<DocumentMeta, "id" | "title" | "awaitingText" | "progress">;
	words: number;
};
function fakeLibrary(rows: Row[]) {
	const load = vi.fn(async (id: string) => {
		const row = rows.find((entry) => entry.meta.id === id);
		return row && !row.meta.awaitingText
			? { meta: row.meta as DocumentMeta, document: textOf(row.words) }
			: null;
	});
	return {
		load,
		list: async () => rows.map((row) => row.meta as DocumentMeta),
	};
}
const doc = (
	id: string,
	words: number,
	awaitingText?: true,
	progress = 0,
): Row => ({
	meta: {
		id,
		title: `Text ${id}`,
		progress,
		...(awaitingText && { awaitingText }),
	},
	words,
});

describe("Lesson 5's own texts", () => {
	it("offers nothing from an empty Library", async () => {
		expect(await ownTexts(fakeLibrary([]))).toEqual([]);
	});

	it("offers texts that are long enough, newest first, and not short ones", async () => {
		const store = fakeLibrary([doc("a", 599), doc("b", 600), doc("c", 5000)]);
		expect((await ownTexts(store)).map((text) => text.id)).toEqual(["b", "c"]);
	});

	it("counts the words still to read, and all of them again once finished", async () => {
		const store = fakeLibrary([
			doc("nearly done", 1000, undefined, 0.95),
			doc("half read", 2000, undefined, 0.5),
			doc("finished", 700, undefined, 1),
		]);
		expect(await ownTexts(store)).toMatchObject([
			{ id: "half read", words: 1000 },
			{ id: "finished", words: 700 },
		]);
	});

	it("skips a text that is not downloaded, without fetching it", async () => {
		const store = fakeLibrary([doc("a", 900, true), doc("b", 900)]);
		expect((await ownTexts(store)).map((text) => text.id)).toEqual(["b"]);
		expect(store.load).not.toHaveBeenCalledWith("a");
	});

	it("counts only the most recent texts, never the whole Library", async () => {
		const rows = Array.from({ length: 40 }, (_, i) => doc(String(i), 10));
		rows.push(doc("old", 5000));
		const store = fakeLibrary(rows);
		expect(await ownTexts(store)).toEqual([]);
		expect(store.load.mock.calls.length).toBeLessThanOrEqual(10);
	});

	it("stops offering at three", async () => {
		const store = fakeLibrary(
			["a", "b", "c", "d", "e"].map((id) => doc(id, 700)),
		);
		expect(await ownTexts(store)).toHaveLength(3);
		expect(store.load).toHaveBeenCalledTimes(3);
	});
});

describe("Lesson 5's speeds", () => {
	const saved = { ...DEFAULT_READER_SETTINGS, wpm: 250 };
	const visit = { saved, active: saved, overridden: [], text: null };

	it("never reach the saved settings or Sync during the visit", () => {
		const skim = editVisit(visit, { wpm: 450 }, ["wpm"]);
		expect(skim.active.wpm).toBe(450);
		expect(skim.saved.wpm).toBe(250);
		expect(skim.sync).toEqual([]);
		const read = editVisit(skim, { wpm: 300, showProgress: false }, ["wpm"]);
		expect(read.active.wpm).toBe(300);
		expect(read.saved.wpm).toBe(250);
		expect(read.sync).toEqual([]);
	});

	it("leave every other setting saving as it does today", () => {
		const edit = editVisit(visit, { wpm: 450, chunkSize: 2 }, ["wpm"]);
		expect(edit.saved.chunkSize).toBe(2);
		expect(edit.saved.wpm).toBe(250);
		expect(edit.sync).toEqual([["chunkSize", 2]]);
		// Outside a Lesson the speed is the text's own, and the Usual Speed stays.
		expect(editVisit(visit, { wpm: 450 }).text).toBe(450);
		expect(editVisit(visit, { wpm: 450 }).saved.wpm).toBe(250);
	});

	it("are saved and synced only when the reader keeps one", async () => {
		const items = new Map<string, string>();
		const storage = {
			getItem: (key: string) => items.get(key) ?? null,
			setItem: (key: string, value: string) => void items.set(key, value),
		};
		const store = { setSetting: vi.fn(async () => undefined) };
		await keepSpeed(250, storage, store);
		expect(store.setSetting).not.toHaveBeenCalled();
		await keepSpeed(420, storage, store);
		expect(loadReaderSettings(storage).wpm).toBe(420);
		expect(store.setSetting).toHaveBeenCalledExactlyOnceWith("wpm", 420);
	});

	it("reaches Sync on a second try when the Library failed the first", async () => {
		const items = new Map<string, string>();
		const storage = {
			getItem: (key: string) => items.get(key) ?? null,
			setItem: (key: string, value: string) => void items.set(key, value),
		};
		const setSetting = vi
			.fn(async () => undefined)
			.mockRejectedValueOnce(new Error("full"));
		await expect(keepSpeed(420, storage, { setSetting })).rejects.toThrow();
		await keepSpeed(420, storage, { setSetting });
		expect(setSetting).toHaveBeenCalledTimes(2);
		expect(loadReaderSettings(storage).wpm).toBe(420);
	});

	it("keeping a speed leaves the reader's other settings as they were", async () => {
		const items = new Map<string, string>();
		const storage = {
			getItem: (key: string) => items.get(key) ?? null,
			setItem: (key: string, value: string) => void items.set(key, value),
		};
		await keepSpeed(100, storage, { setSetting: async () => undefined });
		const before = loadReaderSettings(undefined);
		expect({ ...loadReaderSettings(storage), wpm: before.wpm }).toEqual(before);
	});
});

describe("Lesson 6's voice", () => {
	const en: VoiceLike = {
		voiceURI: "en-1",
		name: "English",
		lang: "en-US",
		localService: true,
		default: true,
	};
	const none: VoiceFacts = {
		language: "en",
		chosen: {},
		serverVoices: false,
		downloaded: false,
		browser: [],
	};
	const server = serverVoices[0]?.voiceURI ?? "";

	it("opens in Listen with a browser voice for the text's language", () => {
		expect(canListen({ ...none, browser: [en] })).toBe(true);
		expect(canListen({ ...none, language: "en-GB", browser: [en] })).toBe(true);
	});

	it("opens in Pacer with no voice, an empty list or a voice for another language", () => {
		expect(canListen(none)).toBe(false);
		expect(canListen({ ...none, browser: [] })).toBe(false);
		expect(canListen({ ...none, browser: [{ ...en, lang: "fr-FR" }] })).toBe(
			false,
		);
	});

	it("opens in Listen with a chosen Server Voice the reader has allowed", () => {
		const chosen = { en: server };
		expect(canListen({ ...none, chosen, serverVoices: true })).toBe(true);
	});

	it("opens in Pacer when a Server Voice is chosen but not allowed or not in the plan", () => {
		expect(canListen({ ...none, chosen: { en: server } })).toBe(false);
		expect(canListen({ ...none, serverVoices: true })).toBe(false);
	});

	it("opens in Listen with the on-device voice only once it is downloaded and chosen", () => {
		const chosen = { en: KOKORO_VOICE.voiceURI };
		expect(canListen({ ...none, chosen, downloaded: true })).toBe(true);
		expect(canListen({ ...none, chosen, downloaded: false })).toBe(false);
		expect(canListen({ ...none, downloaded: true })).toBe(false);
	});

	it("never counts a Server or on-device voice for a text that is not English", () => {
		const chosen = { en: server };
		expect(
			canListen({ ...none, language: "fr", chosen, serverVoices: true }),
		).toBe(false);
	});
});

describe("Whether Listen can speak a practice here", () => {
	afterEach(() => vi.unstubAllGlobals());

	/** Plus, a Server Voice chosen, `acc_a` agreed, and no Device Voice for English. */
	function signedInAs(account: string) {
		const kept: Record<string, string> = {
			"speeedy.listen": JSON.stringify({
				voices: { en: serverVoices[0]?.voiceURI },
			}),
			"speeedy.server-voices": JSON.stringify({ accounts: ["acc_a"] }),
		};
		vi.stubGlobal("window", {
			localStorage: { getItem: (key: string) => kept[key] },
		});
		vi.stubGlobal("fetch", async (path: string) =>
			Response.json(
				path.includes("usage")
					? {
							usedSeconds: 0,
							limitSeconds: 72_000,
							periodKey: "cal:2026-12",
							account,
						}
					: planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
			),
		);
	}

	it("counts a Server Voice only for the Account that agreed to it", async () => {
		signedInAs("acc_a");
		expect(await listenVoice("en")).toBe(true);
		signedInAs("acc_b");
		expect(await listenVoice("en")).toBe(false);
	});
});
