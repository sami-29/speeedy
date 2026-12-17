import "fake-indexeddb/auto";
import { type Document, hashDocument } from "@speeedy/contracts";
import type { SyncDocument } from "@speeedy/sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { createSyncQueue } from "../src/lib/sync/queue.ts";

// Ticket 56: where Sync stands on this device. A text that never downloaded before the server
// copy was wiped, a Plus that ended, and an app too old for the server.

let counter = 0;
let store: LibraryStore;
const ACCOUNT = "acct-1";

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

beforeEach(() => {
	store = createLibraryStore({
		name: `${LIBRARY_DB_NAME}-states-${++counter}`,
		now: () => 1_000,
	});
});

afterEach(() => store.close());

const record = async (id: string, text: string): Promise<SyncDocument> => ({
	id,
	contentHash: await hashDocument(doc(text)),
	language: "en",
	title: `Title ${id}`,
	titleChangedAt: 0,
	languageOverride: null,
	languageOverrideChangedAt: 0,
	position: { block: 2, offset: 3 },
	progress: 0.4,
	positionChangedAt: 500,
});

/** Listed from the account for `account`, its text never downloaded. */
async function listedWithoutText(id: string, account = ACCOUNT) {
	await store.applySync([
		{ kind: "add-document", document: await record(id, `text of ${id}`) },
		{
			kind: "own",
			account,
			documents: [id],
			sessions: [],
			dailyGoalChanges: [],
			trainingResults: [],
		},
	]);
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** A Worker whose account was wiped: a new generation, holding nothing. */
function wipedWorker(generation = "gen-new") {
	const calls: string[] = [];
	let pushed: { documents: { id: string }[] } | undefined;
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push(`${init?.method ?? "GET"} ${url}`);
		if (url.startsWith("/api/sync/pull"))
			return json({
				generation,
				documents: [],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
				cursor: `${generation}.0`,
				reset: true,
				hasMore: false,
				usedBytes: 0,
				account: ACCOUNT,
			});
		if (url === "/api/sync/push") {
			pushed = JSON.parse(String(init?.body));
			return json({ cursor: `${generation}.1`, refused: [] });
		}
		return json({ error: "not_found" }, 404);
	}) as typeof fetch;
	return { fetcher, calls, pushed: () => pushed };
}

describe("a text that never downloaded, after the server copy was wiped (ticket 56)", () => {
	it("is marked gone in one pass, never announced, and the next pass leaves it be", async () => {
		await listedWithoutText("a");
		const worker = wipedWorker();
		const pass = () =>
			runSync({
				port: createLibraryPort(store),
				fetcher: worker.fetcher,
				cursor: "gen-old.9",
				account: ACCOUNT,
			});
		const first = await pass();
		expect(first.status).toBe("synced");
		expect(worker.calls.some((call) => call.includes("announce"))).toBe(false);
		expect(worker.pushed()?.documents).toEqual([]);
		// The reader still has it, with their place, and is told the text is gone.
		const kept = await store.get("a");
		expect(kept).toMatchObject({
			title: "Title a",
			progress: 0.4,
			textGone: true,
		});

		const second = await runSync({
			port: createLibraryPort(store),
			fetcher: worker.fetcher,
			cursor: "gen-new.1",
			account: ACCOUNT,
		});
		expect(second).toMatchObject({ status: "synced", writes: 0 });
	});

	it("is no longer downloaded, so no run asks for it again", async () => {
		await listedWithoutText("a");
		await store.applySync([{ kind: "text-gone", id: "a", gone: true }]);
		expect(await createLibraryPort(store).awaitingText(ACCOUNT)).toEqual([]);
		await store.applySync([{ kind: "text-gone", id: "a", gone: false }]);
		expect(
			(await createLibraryPort(store).awaitingText(ACCOUNT)).map((d) => d.id),
		).toEqual(["a"]);
	});

	it("tells the merge which documents have no text here", async () => {
		await listedWithoutText("a");
		await store.applySync([{ kind: "text-gone", id: "a", gone: true }]);
		const device = await createLibraryPort(store).readDevice("gen-new");
		expect(device.documents[0]).toMatchObject({
			id: "a",
			awaitingText: true,
			textGone: true,
		});
	});
});

describe("the background download (security review of ticket 55, L4)", () => {
	it("asks only for the signed-in Account's texts", async () => {
		await listedWithoutText("mine");
		await listedWithoutText("theirs", "acct-other");
		expect(
			(await createLibraryPort(store).awaitingText(ACCOUNT)).map((d) => d.id),
		).toEqual(["mine"]);
	});

	it("stops on a refusal that is not 'gone', so the rest wait for the next run", async () => {
		await listedWithoutText("a");
		await listedWithoutText("b");
		for (const status of [429, 503]) {
			const asked: string[] = [];
			const fetcher = (async (input: RequestInfo | URL) => {
				asked.push(String(input));
				return json({ error: "busy" }, status);
			}) as typeof fetch;
			const result = await downloadTexts({
				port: createLibraryPort(store),
				fetcher,
				account: ACCOUNT,
			});
			expect(result, String(status)).toEqual({
				downloaded: 0,
				left: 2,
				stopped: true,
			});
			expect(asked).toHaveLength(1);
		}
	});
});

describe("a text in a newer format than this app reads (ticket 56)", () => {
	it("is kept as waiting, marked for an update, and not downloaded again", async () => {
		await listedWithoutText("a");
		const newer = JSON.stringify({ version: 99, pages: [] });
		const fetcher = (async () =>
			new Response(newer, { status: 200 })) as unknown as typeof fetch;
		const result = await downloadTexts({
			port: createLibraryPort(store),
			fetcher,
			account: ACCOUNT,
		});
		expect(result.downloaded).toBe(0);
		expect(await store.get("a")).toMatchObject({
			awaitingText: true,
			newerFormat: 99,
		});
		expect(await createLibraryPort(store).awaitingText(ACCOUNT)).toEqual([]);
	});
});

describe("why a pass could not run (ticket 56)", () => {
	const refusing = (status: number, body: unknown): typeof fetch =>
		(async () => json(body, status)) as unknown as typeof fetch;

	it("says an app too old for the server must update, and holds the changes", async () => {
		const outcome = await runSync({
			port: createLibraryPort(store),
			fetcher: refusing(426, {
				error: "protocol_unsupported",
				current: 4,
				supported: [4],
			}),
			cursor: null,
			account: ACCOUNT,
		});
		expect(outcome).toMatchObject({ status: "unavailable", reason: "update" });
	});

	it("says when Plus ended and until when the synced copy is kept", async () => {
		const outcome = await runSync({
			port: createLibraryPort(store),
			fetcher: refusing(403, {
				error: "plus_inactive",
				endedAt: 100,
				keptUntil: 200,
			}),
			cursor: null,
			account: ACCOUNT,
		});
		expect(outcome).toEqual({
			status: "unavailable",
			reason: "not-plus",
			plusEnded: { endedAt: 100, keptUntil: 200 },
		});
	});

	it("never retries behind the reader's back when only an update can help", async () => {
		const scheduled: number[] = [];
		const queue = createSyncQueue({
			run: async () => ({ status: "unavailable", reason: "update" }),
			timers: {
				after: (ms) => {
					scheduled.push(ms);
					return scheduled.length;
				},
				cancel: () => {},
			},
		});
		await queue.flush();
		expect(scheduled).toEqual([]);
	});
});
