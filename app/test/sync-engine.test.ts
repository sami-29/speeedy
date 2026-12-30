import {
	type DeviceState,
	type LocalWrite,
	type ServerState,
	type SyncDocument,
	syncedCopies,
} from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import {
	downloadTexts,
	runSync,
	type SyncPort,
} from "../src/lib/sync/engine.ts";

// A Worker that answers like worker/src/sync.ts, and a Library that is two arrays. Neither
// touches the network or IndexedDB, so a whole Sync pass runs in milliseconds.

const DOC: SyncDocument = {
	id: "doc-1",
	contentHash: "hash-1",
	language: "en",
	title: "A document",
	titleChangedAt: 0,
	languageOverride: null,
	languageOverrideChangedAt: 0,
	position: { block: 0, offset: 0 },
	progress: 0,
	positionChangedAt: 0,
};

const deviceState = (over: Partial<DeviceState> = {}): DeviceState => ({
	generation: null,
	documents: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
	...over,
});

const serverState = (over: Partial<ServerState> = {}): ServerState => ({
	generation: "gen-1",
	documents: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
	...over,
});

type Calls = {
	pull: string[];
	push: unknown[];
	announce: unknown[];
	put: { id: string; text: string }[];
	get: string[];
	/** The `x-sync-account` header of every call after the pull, in order. */
	named: { path: string; account: string | null }[];
};

function fakeWorker(options: {
	server?: ServerState;
	pullStatus?: number;
	/** Every page says the account has more. */
	hasMore?: boolean;
	/** The `error` the failed pull answers with, as worker/src/sync.ts names it. */
	pullError?: string;
	offline?: boolean;
	text?: string;
	/** The Account the session cookie is for, as the pull names it. */
	account?: string;
	/** What the push answers instead of taking it, as worker/src/sync.ts names it. */
	pushRefused?: { status: number; error: string };
	/** The 413 `error` an announce answers for each document ID it refuses. */
	announceRefused?: Record<string, string>;
	/** The Custom Theme keys each push answers it left out at a cap. */
	leftOut?: string[];
}): { fetcher: typeof fetch; calls: Calls } {
	const calls: Calls = {
		pull: [],
		push: [],
		announce: [],
		put: [],
		get: [],
		named: [],
	};
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
	const server = options.server ?? serverState();
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		if (options.offline) throw new TypeError("network down");
		const url = String(input);
		const method = init?.method ?? "GET";
		if (!url.startsWith("/api/sync/pull"))
			calls.named.push({
				path: url,
				account: new Headers(init?.headers).get("x-sync-account"),
			});
		if (url.startsWith("/api/sync/pull")) {
			calls.pull.push(url);
			if (options.pullStatus)
				return json({ error: options.pullError ?? "no" }, options.pullStatus);
			return json({
				...server,
				cursor: `${server.generation}.9`,
				reset: false,
				hasMore: options.hasMore ?? false,
				usedBytes: 0,
				account: options.account ?? "acct-1",
			});
		}
		if (url === "/api/sync/push") {
			if (options.pushRefused)
				return json(
					{ error: options.pushRefused.error },
					options.pushRefused.status,
				);
			calls.push.push(JSON.parse(String(init?.body)));
			return json({
				cursor: `${server.generation}.10`,
				refused: [],
				...(options.leftOut ? { leftOut: options.leftOut } : {}),
			});
		}
		if (url === "/api/sync/announce") {
			const body = JSON.parse(String(init?.body)) as {
				document: { id: string };
			};
			calls.announce.push(body);
			const refused = options.announceRefused?.[body.document.id];
			if (refused) return json({ error: refused }, 413);
			return json({ status: "upload", id: body.document.id });
		}
		if (url.startsWith("/api/sync/documents/")) {
			const id = decodeURIComponent(url.split("/").pop() ?? "");
			if (method === "PUT") {
				calls.put.push({ id, text: String(init?.body) });
				return json({ ok: true });
			}
			calls.get.push(id);
			return new Response(options.text ?? "", { status: 200 });
		}
		return json({ error: "not_found" }, 404);
	}) as typeof fetch;
	return { fetcher, calls };
}

function fakePort(
	device: DeviceState,
	options: { texts?: Record<string, string> } = {},
): { port: SyncPort; writes: LocalWrite[]; received: string[] } {
	const writes: LocalWrite[] = [];
	const received: string[] = [];
	const texts = options.texts ?? {};
	const port: SyncPort = {
		readDevice: async (generation) => ({ ...device, generation }),
		document: async (id) =>
			device.documents.find((each) => each.id === id) ?? null,
		applyWrites: async (applied) => {
			writes.push(...applied);
			// Kept on this device only: the next read of the device says so.
			for (const write of applied)
				if (write.kind === "set-device-only")
					device.documents = device.documents.map((doc) =>
						doc.id === write.id ? { ...doc, deviceOnly: true } : doc,
					);
		},
		textOf: async (id) => texts[id] ?? null,
		receive: async (document) => {
			received.push(document.id);
			return "stored";
		},
		awaitingText: async () =>
			writes.flatMap((write) =>
				write.kind === "add-document" && !received.includes(write.document.id)
					? [write.document]
					: [],
			),
		newId: () => "new-id",
		now: () => 1_000,
	};
	return { port, writes, received };
}

describe("one Sync pass", () => {
	// Security review of ticket 98, L2.
	it("keeps a theme the account left out at its cap out of what the account holds, so sign-out counts it", async () => {
		const theme = (name: string) => ({
			value: { name, family: "cozy", picks: { light: {}, dark: {} } },
			changedAt: 5,
			owner: "acct-1",
		});
		const device = deviceState({
			generation: "gen-1",
			settings: {
				"customTheme:a": theme("Linen"),
				"customTheme:b": theme("Sky"),
			},
		});
		const { fetcher, calls } = fakeWorker({ leftOut: ["customTheme:b"] });
		const { port } = fakePort(device);
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			account: "acct-1",
		});
		if (outcome.status !== "synced") throw new Error(outcome.status);
		expect(
			Object.keys((calls.push[0] as { settings: object }).settings),
		).toEqual(["customTheme:a", "customTheme:b"]);
		expect(Object.keys(outcome.server.settings)).toEqual(["customTheme:a"]);
		expect(outcome.refused).toBe(0);
		expect(
			syncedCopies({ account: "acct-1", device, server: outcome.server })
				.unsynced,
		).toBe(1);
	});

	it("does nothing on two empty sides, and still records the cursor", async () => {
		const { fetcher, calls } = fakeWorker({});
		const { port, writes } = fakePort(deviceState());
		const outcome = await runSync({ port, fetcher, cursor: null });
		expect(outcome).toEqual({
			status: "synced",
			cursor: "gen-1.10",
			writes: 0,
			uploaded: 0,
			refused: 0,
			usedBytes: 0,
			keptHere: [],
			moved: [],
			holdLeftMs: null,
			server: serverState(),
		});
		expect(calls.pull).toHaveLength(1);
		expect(calls.push).toEqual([
			{
				documents: [],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
				uploads: [],
			},
		]);
		expect(writes).toEqual([]);
	});

	it("announces only what the account keeps of a document (issue 113, N3)", async () => {
		const { fetcher, calls } = fakeWorker({});
		const device = deviceState({
			documents: [
				{
					...DOC,
					deviceOnly: false,
					deviceOnlyChangedAt: 5,
					owner: "acct-1",
					deviceOnlyBy: "acct-other",
					holdUntil: 1,
				},
			],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "the text" } });
		await runSync({ port, fetcher, cursor: null, account: "acct-1" });
		expect(calls.announce).toHaveLength(1);
		expect((calls.announce[0] as { document: unknown }).document).toEqual(DOC);
	});

	it("uploads the text before pushing the record that names it", async () => {
		const { fetcher, calls } = fakeWorker({});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "the text" } });
		const outcome = await runSync({ port, fetcher, cursor: null });
		expect(outcome.status).toBe("synced");
		if (outcome.status !== "synced") return;
		expect(outcome.uploaded).toBe(1);
		expect(calls.announce).toHaveLength(1);
		expect(calls.put).toEqual([{ id: DOC.id, text: "the text" }]);
		const pushed = calls.push[0] as { uploads: string[] };
		// The push names the text it uploaded, so the server can check the hash it stored.
		expect(pushed.uploads).toEqual([DOC.id]);
	});

	it("lists a document the account has and this device does not, and leaves its text for later (ticket 55)", async () => {
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [DOC] }),
			text: "from the account",
		});
		const { port, received, writes } = fakePort(deviceState());
		const outcome = await runSync({ port, fetcher, cursor: null });
		expect(outcome.status).toBe("synced");
		expect(writes).toContainEqual({ kind: "add-document", document: DOC });
		// The pass downloads no text: the background download does, afterwards.
		expect(calls.get).toEqual([]);
		expect(received).toEqual([]);
		expect(await downloadTexts({ port, fetcher, account: "acct-1" })).toEqual({
			downloaded: 1,
			left: 0,
			stopped: false,
		});
		expect(calls.get).toEqual([DOC.id]);
		expect(received).toEqual([DOC.id]);
	});

	it("keeps a new document on this device when the account is full or it is too big (ticket 55)", async () => {
		const big = { ...DOC, id: "doc-big", contentHash: "hash-big" };
		const fits = { ...DOC, id: "doc-fits", contentHash: "hash-fits" };
		const { fetcher, calls } = fakeWorker({
			announceRefused: {
				[DOC.id]: "library_full",
				[big.id]: "document_too_large",
			},
		});
		const device = deviceState({
			documents: [DOC, big, fits].map((doc) => ({
				...doc,
				deviceOnly: false,
				deviceOnlyChangedAt: 0,
				owner: "acct-1",
			})),
		});
		const { port, writes } = fakePort(device, {
			texts: { [DOC.id]: "a", [big.id]: "b", [fits.id]: "c" },
		});
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			account: "acct-1",
		});
		expect(outcome).toMatchObject({
			status: "synced",
			uploaded: 1,
			usedBytes: 1,
			keptHere: [
				{ id: DOC.id, reason: "full" },
				{ id: big.id, reason: "too-big" },
			],
		});
		expect(writes).toContainEqual({
			kind: "set-device-only",
			id: DOC.id,
			at: 1_000,
			by: "acct-1",
		});
		// Only the push after they were kept here went out, and it names neither.
		expect(calls.push).toHaveLength(1);
		const pushed = calls.push[0] as { documents: { id: string }[] };
		expect(pushed.documents.map((doc) => doc.id)).toEqual([fits.id]);
	});

	it("asks First sync's one question when both sides hold documents", async () => {
		const { fetcher } = fakeWorker({
			server: serverState({
				documents: [{ ...DOC, id: "doc-server", contentHash: "hash-2" }],
			}),
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "mine" } });
		const outcome = await runSync({ port, fetcher, cursor: null });
		expect(outcome).toEqual({ status: "question", documents: 1 });
	});

	it("asks even of an empty account when another Account used this device", async () => {
		const { fetcher, calls } = fakeWorker({ account: "acct-b" });
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "theirs" } });
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			account: "acct-b",
			otherAccount: "acct-a",
		});
		expect(outcome).toEqual({ status: "question", documents: 1, records: 0 });
		expect(calls.announce).toEqual([]);
		expect(calls.push).toEqual([]);
	});

	it("sends what was made signed out nowhere when the reader keeps it here", async () => {
		const { fetcher, calls } = fakeWorker({ account: "acct-b" });
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port, writes } = fakePort(device, {
			texts: { [DOC.id]: "theirs" },
		});
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			account: "acct-b",
			otherAccount: "acct-a",
			firstSyncAnswer: "keep",
		});
		expect(outcome).toMatchObject({ status: "synced", uploaded: 0 });
		expect(calls.announce).toEqual([]);
		expect(calls.put).toEqual([]);
		expect(writes).toContainEqual({
			kind: "set-device-only",
			id: DOC.id,
			at: 1_000,
			by: "acct-b",
		});
	});

	it("stops before anything moves when the server answers for another Account (R2)", async () => {
		// A tab still on Account B while Account A signed in elsewhere: the cookie is A's.
		const { fetcher, calls } = fakeWorker({ account: "acct-a" });
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port, writes } = fakePort(device, { texts: { [DOC.id]: "b's" } });
		const outcome = await runSync({
			port,
			fetcher,
			cursor: "g1.3",
			account: "acct-b",
		});
		expect(outcome).toEqual({
			status: "unavailable",
			reason: "account-changed",
		});
		expect(calls.announce).toEqual([]);
		expect(calls.push).toEqual([]);
		expect(writes).toEqual([]);
	});

	it("names the Account the pull answered for on every later call of the pass (Gate M1)", async () => {
		const { fetcher, calls } = fakeWorker({
			account: "acct-a",
			server: serverState({
				documents: [{ ...DOC, id: "doc-server", contentHash: "hash-2" }],
			}),
			text: "from the account",
		});
		const device = deviceState({
			generation: "gen-1",
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "mine" } });
		// Run with no Account named, the pass still holds to the one the pull answered for.
		const outcome = await runSync({ port, fetcher, cursor: "gen-1.3" });
		expect(outcome.status).toBe("synced");
		expect(calls.named.map((each) => each.path)).toEqual([
			"/api/sync/announce",
			`/api/sync/documents/${DOC.id}`,
			"/api/sync/push",
		]);
		expect(calls.named.every((each) => each.account === "acct-a")).toBe(true);
	});

	it("changes nothing here when the server refuses the push for another Account (Gate M1)", async () => {
		// The cookie changed to Account B after the pull answered for A.
		const { fetcher } = fakeWorker({
			account: "acct-a",
			pushRefused: { status: 409, error: "account_changed" },
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port, writes } = fakePort(device, { texts: { [DOC.id]: "a's" } });
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			account: "acct-a",
		});
		expect(outcome).toEqual({
			status: "unavailable",
			reason: "account-changed",
		});
		expect(writes).toEqual([]);
	});

	it("leaves a new import out until its hold ends, and says how long that is (H2)", async () => {
		const { fetcher, calls } = fakeWorker({});
		const held = {
			...DOC,
			deviceOnly: false,
			deviceOnlyChangedAt: 0,
			holdUntil: 1_000 + 12_000,
		};
		const { port } = fakePort(deviceState({ documents: [held] }), {
			texts: { [DOC.id]: "just imported" },
		});
		const outcome = await runSync({ port, fetcher, cursor: null });
		expect(outcome).toMatchObject({
			status: "synced",
			uploaded: 0,
			holdLeftMs: 12_000,
		});
		expect(calls.announce).toEqual([]);
		expect((calls.push[0] as { documents: unknown[] }).documents).toEqual([]);

		const leaving = await runSync({
			port,
			fetcher,
			cursor: null,
			sendHeld: true,
		});
		expect(leaving).toMatchObject({
			status: "synced",
			uploaded: 1,
			holdLeftMs: null,
		});
	});

	it("honours 'Add them to my account': the device's document goes up, the account's comes down", async () => {
		const theirs = { ...DOC, id: "doc-server", contentHash: "hash-2" };
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [theirs] }),
			text: "from the account",
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port, received, writes } = fakePort(device, {
			texts: { [DOC.id]: "mine" },
		});
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			firstSyncAnswer: "add",
		});
		expect(outcome).toMatchObject({ status: "synced", uploaded: 1 });
		expect(calls.put.map((each) => each.id)).toEqual([DOC.id]);
		expect(writes).toContainEqual({ kind: "add-document", document: theirs });
		expect(received).toEqual([]);
		expect(writes.some((write) => write.kind === "set-device-only")).toBe(
			false,
		);
	});

	it("honours 'Keep them on this device only': nothing of the device's goes up", async () => {
		const theirs = { ...DOC, id: "doc-server", contentHash: "hash-2" };
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [theirs] }),
			text: "from the account",
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
			sessions: [
				{
					id: "session-here",
					documentId: DOC.id,
					date: "2026-12-13",
					startedAt: 5,
					activeMs: 60_000,
					wordsRead: 300,
					wpm: 300,
				},
			],
		});
		const { port, writes } = fakePort(device, {
			texts: { [DOC.id]: "mine" },
		});
		const outcome = await runSync({
			port,
			fetcher,
			cursor: null,
			firstSyncAnswer: "keep",
		});
		expect(outcome).toMatchObject({ status: "synced", uploaded: 0 });
		expect(calls.announce).toEqual([]);
		expect(calls.put).toEqual([]);
		const pushed = calls.push[0] as {
			documents: unknown[];
			sessions: unknown[];
		};
		expect(pushed.documents).toEqual([]);
		expect(pushed.sessions).toEqual([]);
		expect(writes).toContainEqual({
			kind: "set-device-only",
			id: DOC.id,
			at: 1_000,
		});
		expect(writes).toContainEqual({ kind: "add-document", document: theirs });
	});

	it("says which open document another device moved, and from where", async () => {
		const further = {
			...DOC,
			position: { block: 3, offset: 12 },
			progress: 0.5,
			positionChangedAt: 9_000,
		};
		const { fetcher } = fakeWorker({
			server: serverState({ documents: [further] }),
		});
		const here = {
			...DOC,
			position: { block: 1, offset: 0 },
			progress: 0.2,
			positionChangedAt: 5_000,
			deviceOnly: false,
			deviceOnlyChangedAt: 0,
		};
		const { port } = fakePort(deviceState({ documents: [here] }));
		const outcome = await runSync({ port, fetcher, cursor: "gen-1.3" });
		expect(outcome).toMatchObject({
			status: "synced",
			moved: [
				{
					id: DOC.id,
					from: { position: { block: 1, offset: 0 }, progress: 0.2 },
					to: { position: { block: 3, offset: 12 }, progress: 0.5 },
					at: 9_000,
				},
			],
		});
	});

	it("moves nothing when this device read later, or only a title changed", async () => {
		const { fetcher } = fakeWorker({
			server: serverState({
				documents: [
					{
						...DOC,
						position: { block: 3, offset: 12 },
						positionChangedAt: 1_000,
						title: "Renamed elsewhere",
						titleChangedAt: 9_000,
					},
				],
			}),
		});
		const here = {
			...DOC,
			position: { block: 1, offset: 0 },
			positionChangedAt: 5_000,
			deviceOnly: false,
			deviceOnlyChangedAt: 0,
		};
		const { port, writes } = fakePort(deviceState({ documents: [here] }));
		const outcome = await runSync({ port, fetcher, cursor: "gen-1.3" });
		expect(outcome).toMatchObject({ status: "synced", moved: [] });
		expect(writes.map((write) => write.kind)).toEqual(["update-document"]);
	});

	it("pulls the whole account whatever cursor it holds, since the merge needs all of it", async () => {
		const { fetcher, calls } = fakeWorker({});
		const { port } = fakePort(deviceState());
		await runSync({ port, fetcher, cursor: "gen-1.4" });
		expect(calls.pull[0]).not.toContain("cursor=");
	});

	it("sends a delete the account knows of, though nothing changed there since the cursor", async () => {
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [DOC] }),
		});
		const device = deviceState({
			tombstones: [
				{ id: DOC.id, contentHash: DOC.contentHash, deletedAt: 500 },
			],
		});
		const { port } = fakePort(device);
		const outcome = await runSync({ port, fetcher, cursor: "gen-1.9" });
		expect(outcome.status).toBe("synced");
		const push = calls.push[0] as { tombstones: { id: string }[] };
		expect(push.tombstones.map((each) => each.id)).toEqual([DOC.id]);
	});

	it("runs First sync again when the account was wiped since this device last synced", async () => {
		const { fetcher } = fakeWorker({
			server: serverState({
				documents: [{ ...DOC, id: "doc-server", contentHash: "hash-2" }],
			}),
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "mine" } });
		const outcome = await runSync({ port, fetcher, cursor: "gen-0.5" });
		expect(outcome).toEqual({ status: "question", documents: 1 });
	});

	it("asks nothing of a device already synced with this generation", async () => {
		const { fetcher } = fakeWorker({
			server: serverState({
				documents: [{ ...DOC, id: "doc-server", contentHash: "hash-2" }],
			}),
		});
		const device = deviceState({
			documents: [{ ...DOC, deviceOnly: false, deviceOnlyChangedAt: 0 }],
		});
		const { port } = fakePort(device, { texts: { [DOC.id]: "mine" } });
		const outcome = await runSync({ port, fetcher, cursor: "gen-1.9" });
		expect(outcome.status).toBe("synced");
	});

	it("reports a signed-out session rather than throwing", async () => {
		const { fetcher } = fakeWorker({ pullStatus: 401 });
		const { port } = fakePort(deviceState());
		expect(await runSync({ port, fetcher, cursor: null })).toEqual({
			status: "unavailable",
			reason: "signed-out",
			detail: undefined,
		});
	});

	it("reports an account without Plus as not-plus", async () => {
		const { fetcher } = fakeWorker({
			pullStatus: 403,
			pullError: "plus_inactive",
		});
		const { port } = fakePort(deviceState());
		expect(await runSync({ port, fetcher, cursor: null })).toEqual({
			status: "unavailable",
			reason: "not-plus",
			detail: undefined,
		});
	});

	it("reports a dead network as offline", async () => {
		const { fetcher } = fakeWorker({ offline: true });
		const { port } = fakePort(deviceState());
		expect(await runSync({ port, fetcher, cursor: null })).toEqual({
			status: "unavailable",
			reason: "offline",
			detail: undefined,
		});
	});
});

// Security reviews of ticket 55 (M4, M3) and 56 (M2).
describe("a long history", () => {
	const sessions = (count: number) =>
		Array.from({ length: count }, (_, n) => ({
			id: `s-${String(n).padStart(5, "0")}`,
			documentId: null,
			date: "2026-12-10",
			startedAt: n,
			activeMs: 1_000,
			wordsRead: 5,
			wpm: 300,
			owner: "acct-1",
		}));

	it("merges nothing from a pull that is not the whole account", async () => {
		const waiting = {
			...DOC,
			deviceOnly: false,
			deviceOnlyChangedAt: 0,
			owner: "acct-1",
			awaitingText: true as const,
		};
		const { port, writes } = fakePort(
			deviceState({
				documents: [waiting],
				tombstones: [
					{ id: "later", contentHash: "h", deletedAt: 1, owner: "acct-1" },
				],
			}),
		);
		const { fetcher, calls } = fakeWorker({ hasMore: true });
		const outcome = await runSync({
			port,
			fetcher,
			cursor: "gen-1.1",
			account: "acct-1",
		});
		// Not marked gone, and the delete still waits here.
		expect(outcome).toMatchObject({ status: "unavailable", reason: "error" });
		expect(writes).toEqual([]);
		expect(calls.push).toEqual([]);
	});

	it("goes up in several pushes, deletes first and before any text", async () => {
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [{ ...DOC, id: "old" }] }),
		});
		const { port, writes } = fakePort(
			deviceState({
				documents: [
					{
						...DOC,
						id: "new",
						contentHash: "hash-new",
						deviceOnly: false,
						deviceOnlyChangedAt: 0,
						owner: "acct-1",
					},
				],
				tombstones: [
					{
						id: "old",
						contentHash: DOC.contentHash,
						deletedAt: 5,
						owner: "acct-1",
					},
				],
				sessions: sessions(400),
			}),
			{ texts: { new: "the text" } },
		);
		const outcome = await runSync({
			port,
			fetcher,
			cursor: "gen-1.1",
			account: "acct-1",
		});
		expect(outcome).toMatchObject({ status: "synced", uploaded: 1 });
		const pushes = calls.push as {
			tombstones: { id: string }[];
			documents: unknown[];
			sessions: { id: string }[];
		}[];
		expect(pushes[0]).toMatchObject({
			tombstones: [{ id: "old" }],
			documents: [],
			sessions: [],
		});
		expect(calls.named.map((each) => each.path).slice(0, 2)).toEqual([
			"/api/sync/push",
			"/api/sync/announce",
		]);
		for (const push of pushes)
			expect(
				push.tombstones.length + push.documents.length + push.sessions.length,
			).toBeLessThanOrEqual(150);
		expect(pushes.flatMap((push) => push.sessions)).toHaveLength(400);
		expect(writes).toContainEqual({ kind: "drop-tombstone", id: "old" });
		// What the account holds now, for the sign-out's removal.
		if (outcome.status !== "synced") return;
		expect(outcome.server.sessions).toHaveLength(400);
		expect(outcome.server.documents.map((doc) => doc.id)).toEqual(["new"]);
		expect(outcome.server.tombstones.map((each) => each.id)).toEqual(["old"]);
	});

	it("makes one push when there are only deletes to send", async () => {
		const { fetcher, calls } = fakeWorker({
			server: serverState({ documents: [DOC] }),
		});
		const { port } = fakePort(
			deviceState({
				tombstones: [
					{ id: DOC.id, contentHash: DOC.contentHash, deletedAt: 5 },
				],
			}),
		);
		expect(await runSync({ port, fetcher, cursor: "gen-1.1" })).toMatchObject({
			status: "synced",
			cursor: "gen-1.10",
		});
		expect(calls.push).toHaveLength(1);
	});

	it("keeps each push well under the Worker's 1 MB, however large its records", async () => {
		const { fetcher, calls } = fakeWorker({});
		const scores = Object.fromEntries(
			Array.from({ length: 5_000 }, (_, n) => [`score-number-${n}`, n]),
		);
		const { port } = fakePort(
			deviceState({
				trainingResults: Array.from({ length: 20 }, (_, n) => ({
					id: `r-${n}`,
					kind: "orp",
					completedAt: 1,
					scores,
					owner: "acct-1",
				})),
			}),
		);
		await runSync({ port, fetcher, cursor: "gen-1.1", account: "acct-1" });
		const sizes = calls.push.map((push) => JSON.stringify(push).length);
		expect(sizes.length).toBeGreaterThan(1);
		expect(Math.max(...sizes)).toBeLessThan(900_000);
	});

	it("does not count a text the account never got as one it holds", async () => {
		const { fetcher } = fakeWorker({});
		const { port } = fakePort(
			deviceState({
				documents: [
					{
						...DOC,
						deviceOnly: false,
						deviceOnlyChangedAt: 0,
						owner: "acct-1",
					},
				],
			}),
		);
		// Its text cannot be read here, so it was never uploaded.
		const outcome = await runSync({
			port,
			fetcher,
			cursor: "gen-1.1",
			account: "acct-1",
		});
		if (outcome.status !== "synced") throw new Error("not synced");
		expect(outcome.server.documents).toEqual([]);
	});
});
