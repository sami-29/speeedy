import "fake-indexeddb/auto";
import { type Document, retypePlaceKey } from "@speeedy/contracts";
import type { ServerState } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { removeSyncedLibrary } from "../src/lib/sync/sign-out.ts";
import { memoryAudioCache } from "../src/lib/voice/audio-cache.ts";
import { fakeAccount } from "./fake-account.ts";

// "Also remove my synced Library from this device" (tickets 49, 56). Only what the account
// already holds goes; device-only documents, another reader's, and changes not yet synced
// stay, and the reader learns how many changes stayed.

const ME = "acct-me";
/** No saved audio to clear: the Library is what these tests are about. */
const clearVoiceAudio = async () => {};
let counter = 0;
let store: LibraryStore;
let clock = 1_000;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

beforeEach(async () => {
	clock = 1_000;
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-sign-out-${++counter}`,
		now: () => clock,
	});
	await store.setSignedIn(ME, 1);
});

afterEach(() => store.close());

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** A Worker that answers every pull with `server`, for `account`. */
function pulling(server: ServerState, account = ME): typeof fetch {
	return (async (input: RequestInfo | URL) => {
		if (!String(input).startsWith("/api/sync/pull"))
			return json({ error: "not_found" }, 404);
		return json({
			...server,
			cursor: `${server.generation}.5`,
			reset: false,
			hasMore: false,
			usedBytes: 0,
			account,
		});
	}) as typeof fetch;
}

/** The account as this device's last pass left it: everything here, as it is here. */
async function accountAsHere(): Promise<ServerState> {
	const device = await createLibraryPort(store).readDevice("g1");
	const strip = <T extends { owner?: string }>({ owner: _o, ...rest }: T) =>
		rest;
	return {
		generation: "g1",
		documents: device.documents
			.filter((each) => !each.deviceOnly && each.owner === ME)
			.map(
				({
					deviceOnly: _d,
					deviceOnlyChangedAt: _c,
					owner: _o,
					holdUntil: _h,
					...rest
				}) => rest,
			),
		tombstones: [],
		sessions: device.sessions.filter((each) => each.owner === ME).map(strip),
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	};
}

describe("removing the synced Library on sign-out", () => {
	it("removes the Account's synced documents, their text and Sessions, and keeps the rest", async () => {
		const synced = (
			await store.addDocument({
				document: doc("synced"),
				title: "Synced",
				language: "en",
			})
		).meta;
		await store.addSession({
			documentId: synced.id,
			date: "2026-12-10",
			startedAt: 1,
			activeMs: 1000,
			wordsRead: 10,
			wpm: 300,
		} as Parameters<LibraryStore["addSession"]>[0]);
		await store.setCurrent(synced.id);
		const server = await accountAsHere();

		const kept = (
			await store.addDocument({
				document: doc("kept here"),
				title: "Kept",
				language: "en",
			})
		).meta;
		await store.setDeviceOnly(kept.id, true);
		await store.setSignedIn(null, 2);
		const signedOutDoc = (
			await store.addDocument({
				document: doc("made signed out"),
				title: "Nobody's",
				language: "en",
			})
		).meta;

		const result = await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toEqual({ removed: 1, unsynced: 0 });
		expect(await store.get(synced.id)).toBeNull();
		expect(await store.load(synced.id)).toBeNull();
		expect(await store.sessions()).toEqual([]);
		expect(await store.currentId()).toBeNull();
		expect(await store.get(kept.id)).not.toBeNull();
		expect(await store.get(signedOutDoc.id)).not.toBeNull();
	});

	it("keeps Custom Themes on this device, as every synced setting, and counts one the account has not got (ticket 98)", async () => {
		const linen = {
			name: "Linen",
			family: "cozy",
			picks: { light: { paper: "#fef3dd" }, dark: {} },
		};
		await store.setSetting("customTheme:a", linen);
		await store.setSetting("customTheme:b", { ...linen, name: "Sky" });
		const server = {
			...(await accountAsHere()),
			settings: { "customTheme:a": { value: linen, changedAt: clock } },
		};
		const result = await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toEqual({ removed: 0, unsynced: 1 });
		expect(Object.keys(await store.settings()).sort()).toEqual([
			"customTheme:a",
			"customTheme:b",
		]);
	});

	it("keeps typing places on this device, as every synced setting, and counts one the account has not got (ticket 124)", async () => {
		const a = retypePlaceKey("e".repeat(64));
		const b = retypePlaceKey("f".repeat(64));
		const place = { offset: 10, finishedWords: 2 };
		await store.setSetting(a, place);
		await store.setSetting(b, { offset: 20, finishedWords: 4 });
		const server = {
			...(await accountAsHere()),
			settings: { [a]: { value: place, changedAt: clock } },
		};
		const result = await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toEqual({ removed: 0, unsynced: 1 });
		expect(Object.keys(await store.settings()).sort()).toEqual([a, b].sort());
	});

	it("keeps a document read further here than the account knows, and says so", async () => {
		const meta = (
			await store.addDocument({
				document: doc("ahead"),
				title: "Ahead",
				language: "en",
			})
		).meta;
		const server = await accountAsHere();
		clock = 5_000;
		await store.savePosition(meta.id, { block: 0, offset: 2 }, 0.5);

		const result = await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toEqual({ removed: 0, unsynced: 1 });
		expect(await store.get(meta.id)).not.toBeNull();
	});

	it("removes nothing when the account cannot be reached, or answers for someone else", async () => {
		const meta = (
			await store.addDocument({
				document: doc("offline"),
				title: "Offline",
				language: "en",
			})
		).meta;
		const server = await accountAsHere();
		const offline = (async () => {
			throw new TypeError("network down");
		}) as unknown as typeof fetch;
		expect(
			await removeSyncedLibrary({
				clearVoiceAudio,
				store,
				fetcher: offline,
				account: ME,
			}),
		).toBe("unreachable");
		expect(
			await removeSyncedLibrary({
				clearVoiceAudio,
				store,
				fetcher: pulling(server, "acct-other"),
				account: ME,
			}),
		).toBe("unreachable");
		expect(await store.get(meta.id)).not.toBeNull();
	});

	it("keeps a document changed while the account is read", async () => {
		const meta = (
			await store.addDocument({
				document: doc("racing"),
				title: "Racing",
				language: "en",
			})
		).meta;
		const server = await accountAsHere();
		// A rename lands while the account is being read.
		const fetcher = (async (input: RequestInfo | URL) => {
			clock = 9_000;
			await store.rename(meta.id, "Renamed meanwhile");
			return pulling(server)(input);
		}) as typeof fetch;
		const result = await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher,
			account: ME,
		});
		expect(result).toEqual({ removed: 0, unsynced: 1 });
		expect((await store.get(meta.id))?.title).toBe("Renamed meanwhile");
	});

	it("removes in the Library only records still as they were checked", async () => {
		const meta = (
			await store.addDocument({
				document: doc("checked"),
				title: "Checked",
				language: "en",
			})
		).meta;
		const [checked] = (await createLibraryPort(store).readDevice("g1"))
			.documents;
		clock = 9_000;
		await store.rename(meta.id, "Changed after the check");
		expect(
			await store.removeSynced(ME, {
				documents: checked ? [checked] : [],
				sessions: [],
			}),
		).toBe(0);
		expect(await store.get(meta.id)).not.toBeNull();
		// Nor another Account's, whatever the caller asks.
		expect(
			await store.removeSynced("acct-other", {
				documents: (await createLibraryPort(store).readDevice("g1")).documents,
				sessions: [],
			}),
		).toBe(0);
		expect(await store.get(meta.id)).not.toBeNull();
	});
});

// Security review of ticket 56, H1: after "removed from this device" the Library stays empty,
// whatever Sync was doing in this tab or another.
describe("Sync still at work while the Library is removed", () => {
	let name = "";
	let tab: LibraryStore;
	let account: ReturnType<typeof fakeAccount>;

	const open = () => createLibraryStore({ name, now: () => clock });
	const pass = (on: LibraryStore) =>
		runSync({
			port: createLibraryPort(on, { now: () => clock }),
			fetcher: account.fetcher,
			cursor: "gen-1.1",
			account: ME,
		});
	const remove = () =>
		removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: account.fetcher,
			account: ME,
		});

	beforeEach(async () => {
		store.close();
		name = `${LIBRARY_DB_NAME}-sign-out-tabs-${++counter}`;
		store = open();
		tab = open();
		account = fakeAccount(ME);
		await store.setSignedIn(ME, 1);
		await account.hold("one", doc("first text"), { positionChangedAt: 9 });
		await account.hold("two", doc("second text"));
		expect((await pass(store)).status).toBe("synced");
		expect(await store.list()).toHaveLength(2);
	});
	afterEach(() => tab.close());

	it("keeps no text that was in flight when the removal ran", async () => {
		account.onCall(async (call) => {
			if (call.path !== "documents") return;
			account.onCall(() => undefined);
			expect(await remove()).toMatchObject({ removed: 2 });
		});
		await downloadTexts({
			port: createLibraryPort(tab),
			fetcher: account.fetcher,
			account: ME,
		});
		expect(await store.list()).toEqual([]);
		expect(await store.load("one")).toBeNull();
	});

	it("lists nothing again in a pass another tab runs before the sign-out", async () => {
		expect(await remove()).toMatchObject({ removed: 2 });
		await pass(tab).catch(() => undefined);
		expect(await store.list()).toEqual([]);
		expect(await store.sessions()).toEqual([]);
	});

	it("applies nothing of a pass that read the Library before the removal", async () => {
		await account.hold("three", doc("third text"));
		account.onCall(async (call) => {
			if (call.path !== "push") return;
			account.onCall(() => undefined);
			await remove();
			// Signed out, and back in, before that pass has its answer.
			clock += 1_000;
			await store.setSignedIn(null);
			clock += 1_000;
			await store.setSignedIn(ME);
		});
		await pass(tab).catch(() => undefined);
		expect(await store.list()).toEqual([]);
	});

	it("brings the Library back when the same Account signs in again", async () => {
		await remove();
		clock += 1_000;
		await store.setSignedIn(null);
		// Still signed out: a late pass changes nothing.
		await pass(tab).catch(() => undefined);
		expect(await store.list()).toEqual([]);
		clock += 1_000;
		await tab.setSignedIn(ME);
		expect((await pass(tab)).status).toBe("synced");
		expect(await store.list()).toHaveLength(2);
	});

	it("brings it back when the sign-out failed", async () => {
		await remove();
		await store.endSignOut();
		expect((await pass(store)).status).toBe("synced");
		expect(await store.list()).toHaveLength(2);
	});

	it("lets Sync go on when nothing could be removed", async () => {
		account.onCall(() => new Response("{}", { status: 503 }));
		expect(await remove()).toBe("unreachable");
		account.onCall(() => undefined);
		expect((await pass(tab)).status).toBe("synced");
	});

	it("does not stop Sync for good when the page went away mid sign-out", async () => {
		await remove();
		clock += 10 * 60_000;
		expect((await pass(tab)).status).toBe("synced");
	});
});

// Security review of ticket 56, M2: with a long history every read of the account counts.
it("removes what the last pass found synced, without reading the account again", async () => {
	await store.addDocument({
		document: doc("synced"),
		title: "Synced",
		language: "en",
	});
	const server = await accountAsHere();
	const offline = (async () => {
		throw new TypeError("network down");
	}) as unknown as typeof fetch;
	expect(
		await removeSyncedLibrary({
			clearVoiceAudio,
			store,
			fetcher: offline,
			account: ME,
			server,
		}),
	).toEqual({ removed: 1, unsynced: 0 });
	expect(await store.list()).toEqual([]);
});

// Ticket 122: the saved voice audio is the reader's text as sound, so it leaves with the Library.
describe("removing the saved voice audio on sign-out", () => {
	const savedAudio = async () => {
		const audio = memoryAudioCache();
		await audio.saver()("sentence", {
			samples: new Float32Array(10),
			sampleRate: 24_000,
			words: [],
		});
		return audio;
	};

	it("clears the saved audio along with the synced Library", async () => {
		const audio = await savedAudio();
		const server = await accountAsHere();
		const result = await removeSyncedLibrary({
			clearVoiceAudio: () => audio.clear(),
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toEqual({ removed: 0, unsynced: 0 });
		expect(await audio.size()).toBe(0);
	});

	// Standards 5: a stuck audio database is not "couldn't reach Speeedy".
	it("leaves the Library in place and says the saved audio would not clear, when it will not", async () => {
		const synced = (
			await store.addDocument({
				document: doc("synced"),
				title: "Synced",
				language: "en",
			})
		).meta;
		const server = await accountAsHere();
		const result = await removeSyncedLibrary({
			clearVoiceAudio: () => Promise.reject(new Error("stuck")),
			store,
			fetcher: pulling(server),
			account: ME,
		});
		expect(result).toBe("audio_stuck");
		expect(await store.get(synced.id)).not.toBeNull();
		// Not signing out: Sync may still write, as after any other failed removal.
		await expect(store.applySync([], 0)).resolves.toBeUndefined();
	});

	it("keeps the saved audio when the account could not be read, since nothing was removed", async () => {
		const audio = await savedAudio();
		const offline = (async () => {
			throw new TypeError("network down");
		}) as unknown as typeof fetch;
		expect(
			await removeSyncedLibrary({
				clearVoiceAudio: () => audio.clear(),
				store,
				fetcher: offline,
				account: ME,
			}),
		).toBe("unreachable");
		expect(await audio.size()).toBeGreaterThan(0);
	});
});
