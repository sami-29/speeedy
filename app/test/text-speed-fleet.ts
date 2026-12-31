import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { SyncError } from "@speeedy/sync";
import { openDB } from "idb";
import { afterEach, beforeEach } from "vitest";
import { createLibraryPort } from "../src/lib/library/port.ts";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
	textSpeed,
} from "../src/lib/library/store.ts";
import { downloadTexts, runSync } from "../src/lib/sync/engine.ts";
import { fakeAccount } from "./fake-account.ts";

// Devices of one Account for tests of a text's own speed (ticket 143, gate:adversarial): real
// Libraries on fake IndexedDB, the app's own Sync engine, and one server copy that merges with
// the Worker's rules and, like the Worker, answers 400 to a record its guard refuses.

export const ME = "acct-1";

export const text = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((each) => ({
		kind: "paragraph",
		text: each,
		spans: [],
	})),
});

/** The one clock every device of a fleet reads. */
export const clock = { now: 100_000 };

let counter = 0;

const without = (record: Record<string, unknown>) => {
	const { wpm: _wpm, wpmChangedAt: _at, ...rest } = record;
	return rest;
};

/** What an app from before Text Speeds sends: its records know nothing of the speed. */
function strippedBody(body: BodyInit | null | undefined) {
	if (typeof body !== "string") return body;
	const parsed = JSON.parse(body) as {
		documents?: Record<string, unknown>[];
		document?: Record<string, unknown>;
	};
	if (parsed.documents) parsed.documents = parsed.documents.map(without);
	if (parsed.document) parsed.document = without(parsed.document);
	return JSON.stringify(parsed);
}

/** What an app from before Text Speeds reads: the account's records, without the speed. */
async function strippedAnswer(answer: Response) {
	if (!answer.headers.get("content-type")?.includes("json")) return answer;
	const parsed = (await answer.clone().json()) as {
		documents?: Record<string, unknown>[];
	};
	if (!parsed.documents) return answer;
	return new Response(
		JSON.stringify({ ...parsed, documents: parsed.documents.map(without) }),
		{ status: answer.status, headers: answer.headers },
	);
}

export type Fleet = ReturnType<typeof createFleet>;

export function createFleet() {
	let account = fakeAccount(ME);
	const opened: LibraryStore[] = [];

	/** The account's answer, with a record its guard refuses turned into a 400, as the Worker does. */
	const refusing: typeof fetch = async (input, init) => {
		try {
			return await account.fetcher(input, init);
		} catch (error) {
			if (error instanceof SyncError)
				return new Response(JSON.stringify({ error: "invalid_request" }), {
					status: 400,
					headers: { "content-type": "application/json" },
				});
			throw error;
		}
	};

	function device(options: { older?: boolean; now?: () => number } = {}) {
		const now = options.now ?? (() => clock.now);
		const name = `${LIBRARY_DB_NAME}-speed-fleet-${++counter}`;
		const store = createLibraryStore({ name, now });
		opened.push(store);
		let cursor: string | null = null;
		const fetcher: typeof fetch = options.older
			? async (input, init) =>
					strippedAnswer(
						await refusing(input, { ...init, body: strippedBody(init?.body) }),
					)
			: refusing;
		const port = () => createLibraryPort(store, { now });
		return {
			store,
			port,
			/** Writes a stored record as it is, as data an earlier build left behind would be. */
			async plant(record: Record<string, unknown>) {
				const db = await openDB(name);
				await db.put("documents", record);
				db.close();
			},
			async sync(
				pass: {
					sendHeld?: boolean;
					otherAccount?: string;
					firstSyncAnswer?: "add" | "keep";
				} = {},
			) {
				const outcome = await runSync({
					port: port(),
					fetcher,
					cursor,
					account: ME,
					...pass,
				});
				if (outcome.status !== "synced")
					throw new Error(JSON.stringify(outcome));
				cursor = outcome.cursor;
				await downloadTexts({ port: port(), fetcher, account: ME });
				return outcome;
			},
			async metas() {
				return store.list();
			},
			async speedOf(hash: string) {
				const meta = (await store.list()).find(
					(each) => each.contentHash === hash,
				);
				return meta ? textSpeed(meta) : undefined;
			},
			async metaOf(hash: string) {
				return (await store.list()).find((each) => each.contentHash === hash);
			},
		};
	}

	return {
		device,
		get account() {
			return account;
		},
		reset() {
			account = fakeAccount(ME);
		},
		/** Every push the account was sent, in order. */
		pushes: () =>
			account.calls.filter((call) => call.path === "push" && call.body),
		close() {
			for (const each of opened.splice(0)) each.close();
		},
	};
}

/** A fleet that starts clean before each test and is closed after it. */
export function useFleet() {
	const fleet = createFleet();
	beforeEach(() => {
		clock.now = 100_000;
		fleet.reset();
	});
	afterEach(() => fleet.close());
	return fleet;
}

/** An in-memory `Storage`, for the speeds waiting on a page that went away. */
export function memoryStorage(initial: Record<string, string> = {}) {
	const held = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => held.get(key) ?? null,
		setItem: (key: string, value: string) => void held.set(key, value),
		removeItem: (key: string) => void held.delete(key),
		key: (index: number) => [...held.keys()][index] ?? null,
		get length() {
			return held.size;
		},
	};
}
