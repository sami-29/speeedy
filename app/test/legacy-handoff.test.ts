import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	HANDOFF_VERSION,
	type HandoffStatus,
	type HandoffWindowLike,
	PAGES_DEV_ORIGIN,
	parseHandoffPayload,
	startHandoffReceiver,
} from "../src/lib/legacy-import/handoff.ts";
import { parseLegacyText } from "../src/lib/legacy-import/parse.ts";
import { loadLegacyState } from "../src/lib/legacy-import/state.ts";
import {
	createLibraryStore,
	type LibraryStore,
} from "../src/lib/library/store.ts";

let counter = 0;
let library: LibraryStore;
const opened: LibraryStore[] = [];

beforeEach(() => {
	library = createLibraryStore({ name: `legacy-handoff-${++counter}` });
	opened.push(library);
});

afterEach(() => {
	for (const each of opened.splice(0)) each.close();
});

function memoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
	};
}

function makeWindow(hasOpener = true) {
	const listeners = new Set<
		(event: { origin: string; source: unknown; data: unknown }) => void
	>();
	const posted: Array<{ message: unknown; targetOrigin: string }> = [];
	const opener = hasOpener
		? {
				postMessage(message: unknown, targetOrigin: string) {
					posted.push({ message, targetOrigin });
				},
			}
		: null;
	const win: HandoffWindowLike = {
		opener,
		addEventListener(_type, fn) {
			listeners.add(fn);
		},
		removeEventListener(_type, fn) {
			listeners.delete(fn);
		},
	};
	const dispatch = (origin: string, source: unknown, data: unknown) => {
		for (const fn of [...listeners]) fn({ origin, source, data });
	};
	return { win, opener, posted, dispatch };
}

describe("parseHandoffPayload", () => {
	it("accepts a valid v1 handoff payload and rejects malformed messages", () => {
		expect(
			parseHandoffPayload({
				type: "speeedy:move:payload",
				version: 1,
				payload: { documents: [], profile: null, lastDocumentId: "a" },
			}),
		).toEqual({ documents: [], profile: null, lastDocumentId: "a" });
		expect(
			parseHandoffPayload({
				type: "speeedy:move:payload",
				version: 2,
				payload: { documents: [] },
			}),
		).toBeNull();
		expect(
			parseHandoffPayload({
				type: "speeedy:move:payload",
				version: 1,
				payload: { documents: "not-an-array" },
			}),
		).toBeNull();
	});
});

describe("startHandoffReceiver", () => {
	it("reports standalone when opened without window.opener", () => {
		const { win, posted } = makeWindow(false);
		const statuses: HandoffStatus[] = [];
		startHandoffReceiver({
			win,
			deps: { library, storage: memoryStorage(), parse: parseLegacyText },
			onStatus: (s) => statuses.push(s),
		});
		expect(statuses).toEqual([{ state: "standalone" }]);
		expect(posted).toEqual([]);
	});

	it("ignores messages from unexpected origins or non-opener windows", async () => {
		const { win, opener, posted, dispatch } = makeWindow(true);
		const statuses: HandoffStatus[] = [];

		startHandoffReceiver({
			win,
			deps: { library, storage: memoryStorage(), parse: parseLegacyText },
			onStatus: (s) => statuses.push(s),
		});
		expect(posted).toEqual([
			{
				message: { type: "speeedy:move:ready", version: HANDOFF_VERSION },
				targetOrigin: PAGES_DEV_ORIGIN,
			},
		]);

		// Wrong origin (subdomain spoofing)
		dispatch("https://evil.speeedy.pages.dev", opener, {
			type: "speeedy:move:payload",
			version: 1,
			payload: {
				documents: [{ id: "1", title: "Evil", text: "Hello world" }],
				profile: null,
				lastDocumentId: null,
			},
		});
		// Right origin, wrong source window
		dispatch(
			PAGES_DEV_ORIGIN,
			{},
			{
				type: "speeedy:move:payload",
				version: 1,
				payload: {
					documents: [{ id: "1", title: "Wrong window", text: "Hello world" }],
					profile: null,
					lastDocumentId: null,
				},
			},
		);

		await new Promise((r) => setTimeout(r, 20));
		expect(await library.list()).toEqual([]);
		expect(statuses).toEqual([{ state: "waiting" }]);
	});

	it("imports documents from exact pages.dev origin, deduplicates by content hash, and replies done", async () => {
		const { win, opener, posted, dispatch } = makeWindow(true);
		const storage = memoryStorage();
		const statuses: HandoffStatus[] = [];
		let resolveDone!: () => void;
		const finished = new Promise<void>((r) => {
			resolveDone = r;
		});

		startHandoffReceiver({
			win,
			deps: { library, storage, parse: parseLegacyText },
			onStatus: (s) => {
				statuses.push(s);
				if (s.state === "done" || s.state === "error") resolveDone();
			},
		});

		dispatch(PAGES_DEV_ORIGIN, opener, {
			type: "speeedy:move:payload",
			version: 1,
			payload: {
				documents: [
					{
						id: "1",
						title: "First",
						text: "Alpha beta gamma delta epsilon.",
						savedAt: "2026-03-01T10:00:00.000Z",
					},
					{
						id: "2",
						title: "Dup",
						text: "Alpha beta gamma delta epsilon.",
						savedAt: "2026-03-02T10:00:00.000Z",
					},
				],
				profile: null,
				lastDocumentId: "1",
			},
		});

		await finished;
		const docs = await library.list();
		expect(docs).toHaveLength(1);
		expect(docs[0]?.title).toBe("First");
		expect(statuses.at(-1)).toMatchObject({
			state: "done",
			result: {
				documents: { imported: 1, duplicate: 1, skipped: 0 },
			},
		});
		expect(posted.at(-1)).toEqual({
			message: {
				type: "speeedy:move:done",
				version: HANDOFF_VERSION,
				imported: 1,
				duplicate: 1,
				skipped: 0,
			},
			targetOrigin: PAGES_DEV_ORIGIN,
		});
		expect(loadLegacyState(storage)).toMatchObject({
			checked: true,
			found: true,
			brought: 2,
		});
	});
});
