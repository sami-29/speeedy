import { type Document, hashDocument } from "@speeedy/contracts";
import {
	applyPush,
	mergeTombstones,
	type Push,
	type ServerState,
	type SyncDocument,
} from "@speeedy/sync";

// One Account's server copy in memory, answering the Sync calls as worker/src/sync.ts does
// (worker/test/sync-two-clients.test.ts runs the engine against the real one). Several devices,
// each a real Library, can sync with it.

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** The Worker takes no title over 1,000 characters. */
const tooLong = (document: SyncDocument) => document.title.length > 1_000;

export type Call = { method: string; path: string; id?: string; body?: Push };

/** An Account's server copy with nothing in it. */
export const emptyServer = (generation = "gen-1"): ServerState => ({
	generation,
	documents: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
});

export function fakeAccount(account = "acct-1") {
	let state: ServerState = emptyServer();
	let counter = 0;
	const texts = new Map<string, string>();
	const pending = new Map<string, SyncDocument>();
	const calls: Call[] = [];
	/** Runs before a call is answered: what the reader does meanwhile, or an answer instead. */
	let before: (call: Call) => unknown = () => undefined;

	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "https://speeedy.test");
		const method = init?.method ?? "GET";
		const route = url.pathname.replace("/api/sync/", "");
		const id = route.startsWith("documents/")
			? decodeURIComponent(route.slice("documents/".length))
			: undefined;
		const call: Call = {
			method,
			path: id === undefined ? route : "documents",
			...(id === undefined ? {} : { id }),
			...(route === "push"
				? { body: JSON.parse(String(init?.body)) as Push }
				: {}),
		};
		calls.push(call);
		const instead = await before(call);
		if (init?.signal?.aborted) throw new DOMException("gone", "AbortError");
		if (instead instanceof Response) return instead;
		if (route === "pull")
			return json({
				...state,
				cursor: `${state.generation}.${counter}`,
				reset: false,
				hasMore: false,
				usedBytes: 0,
				account,
			});
		if (route === "push") {
			const pushed = call.body as Push;
			if (pushed.documents.some(tooLong))
				return json({ error: "invalid_request" }, 400);
			// The Worker ignores a document whose text it does not hold.
			const held = new Set(state.documents.map((doc) => doc.id));
			const hashes = new Set(state.documents.map((doc) => doc.contentHash));
			const { server, refused } = applyPush(state, {
				...pushed,
				documents: pushed.documents.filter(
					(doc) => held.has(doc.id) || hashes.has(doc.contentHash),
				),
			});
			state = server;
			const live = new Set(state.documents.map((doc) => doc.id));
			for (const key of texts.keys()) if (!live.has(key)) texts.delete(key);
			counter++;
			return json({ cursor: `${state.generation}.${counter}`, refused });
		}
		if (route === "announce") {
			const { document } = JSON.parse(String(init?.body)) as {
				document: SyncDocument;
			};
			if (tooLong(document)) return json({ error: "invalid_request" }, 400);
			const twin = state.documents.find(
				(doc) => doc.contentHash === document.contentHash,
			);
			if (twin) return json({ status: "exists", existingId: twin.id });
			pending.set(document.id, document);
			return json({ status: "upload", id: document.id });
		}
		if (id !== undefined && method === "PUT") {
			const document = pending.get(id);
			if (!document) return json({ error: "not_announced" }, 404);
			pending.delete(id);
			texts.set(id, String(init?.body));
			state = { ...state, documents: [...state.documents, document] };
			counter++;
			return json({ ok: true });
		}
		if (id !== undefined) {
			const text = texts.get(id);
			return text === undefined
				? json({ error: "not_found" }, 404)
				: new Response(text, { status: 200 });
		}
		return json({ error: "not_found" }, 404);
	}) as typeof fetch;

	return {
		fetcher,
		calls,
		get state() {
			return state;
		},
		/** What happens while a call is on its way. */
		onCall(given: (call: Call) => unknown) {
			before = given;
		},
		/** The account already holds this text. */
		async hold(
			id: string,
			document: Document,
			over: Partial<SyncDocument> = {},
		): Promise<SyncDocument> {
			const record: SyncDocument = {
				id,
				contentHash: await hashDocument(document),
				language: "en",
				title: `Title ${id}`,
				titleChangedAt: 0,
				languageOverride: null,
				languageOverrideChangedAt: 0,
				position: { block: 0, offset: 0 },
				progress: 0,
				positionChangedAt: 0,
				...over,
			};
			state = { ...state, documents: [...state.documents, record] };
			texts.set(id, JSON.stringify(document));
			counter++;
			return record;
		},
		/** Another device deletes a document. */
		drop(id: string, deletedAt: number) {
			const held = state.documents.find((doc) => doc.id === id);
			state = {
				...state,
				documents: state.documents.filter((doc) => doc.id !== id),
				tombstones: mergeTombstones(state.tombstones, [
					{ id, contentHash: held?.contentHash ?? "", deletedAt },
				]),
			};
			texts.delete(id);
			counter++;
		},
		/** Sync is turned off and on again elsewhere: a new, empty copy. */
		wipe() {
			state = emptyServer(`${state.generation}-again`);
			texts.clear();
			pending.clear();
		},
	};
}
