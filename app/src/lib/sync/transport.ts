import type { Push, Refusal, ServerState, SyncDocument } from "@speeedy/sync";

// The app's side of Sync's HTTP surface (worker/src/sync.ts, ticket 53). Same-origin JSON with
// the session cookie, like `account/client.ts`, and never a thrown error: a network failure is
// an answer the engine can retry, not an exception a page has to catch.

/** `GET /api/sync/pull`'s answer: the account's state, plus where the next page starts. */
export type PullPage = ServerState & {
	cursor: string;
	/** The device's cursor was for another generation (a wipe happened): start over. */
	reset: boolean;
	hasMore: boolean;
	usedBytes: number;
};

/** Why a call did not succeed, in the engine's terms rather than HTTP's. */
export type SyncFailure =
	| { kind: "offline" }
	| { kind: "signed-out" }
	| { kind: "not-plus" }
	| { kind: "error"; status: number; error: string };

const FAILURE_KINDS: Record<number, "signed-out" | "not-plus"> = {
	401: "signed-out",
	403: "not-plus",
	402: "not-plus",
	426: "not-plus",
};

async function call(
	fetcher: typeof fetch,
	path: string,
	init: RequestInit,
): Promise<Response | SyncFailure> {
	try {
		return await fetcher(path, {
			...init,
			credentials: "same-origin",
			headers: { "content-type": "application/json", ...init.headers },
		});
	} catch {
		return { kind: "offline" };
	}
}

async function failureOf(response: Response): Promise<SyncFailure> {
	const kind = FAILURE_KINDS[response.status];
	if (kind) return { kind };
	let error = "unknown";
	try {
		const body = (await response.json()) as { error?: unknown };
		if (typeof body.error === "string") error = body.error;
	} catch {
		// A non-JSON body still means the call failed; the status is the useful part.
	}
	return { kind: "error", status: response.status, error };
}

export function isFailure(
	answer: Response | SyncFailure,
): answer is SyncFailure {
	return !(answer instanceof Response);
}

/** For the already-parsed answers (`pullAll`, `pushSync`, …), where no Response is left. */
export function isSyncFailure(value: unknown): value is SyncFailure {
	return typeof value === "object" && value !== null && "kind" in value;
}

export async function pullSync(
	fetcher: typeof fetch,
	cursor: string | null,
	limit?: number,
): Promise<PullPage | SyncFailure> {
	const query = new URLSearchParams();
	if (cursor) query.set("cursor", cursor);
	if (limit) query.set("limit", String(limit));
	const path = `/api/sync/pull${query.size > 0 ? `?${query}` : ""}`;
	const answer = await call(fetcher, path, { method: "GET" });
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return (await answer.json()) as PullPage;
}

/** Every page of the account's state, oldest first, until the server says there is no more. */
export async function pullAll(
	fetcher: typeof fetch,
	cursor: string | null,
	pages = 20,
): Promise<PullPage | SyncFailure> {
	const first = await pullSync(fetcher, cursor);
	if (isSyncFailure(first)) return first;
	const state: PullPage = { ...first };
	for (let page = 1; page < pages && state.hasMore; page++) {
		const next = await pullSync(fetcher, state.cursor);
		if (isSyncFailure(next)) return next;
		state.documents = [...state.documents, ...next.documents];
		state.tombstones = [...state.tombstones, ...next.tombstones];
		state.sessions = [...state.sessions, ...next.sessions];
		state.settings = { ...state.settings, ...next.settings };
		state.dailyGoalChanges = [
			...state.dailyGoalChanges,
			...next.dailyGoalChanges,
		];
		state.trainingResults = [...state.trainingResults, ...next.trainingResults];
		state.cursor = next.cursor;
		state.hasMore = next.hasMore;
		state.usedBytes = next.usedBytes;
	}
	return state;
}

export async function pushSync(
	fetcher: typeof fetch,
	push: Push,
): Promise<{ cursor: string; refused: Refusal[] } | SyncFailure> {
	const answer = await call(fetcher, "/api/sync/push", {
		method: "POST",
		body: JSON.stringify(push),
	});
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return (await answer.json()) as { cursor: string; refused: Refusal[] };
}

/**
 * `POST /api/sync/announce`: says how many bytes a document's text is, and asks the server
 * whether to upload it. `status` is `upload` when it wants the text, `already` when it holds
 * that hash, and `full` when the account is out of room.
 */
export async function announceDocument(
	fetcher: typeof fetch,
	document: SyncDocument,
	byteSize: number,
): Promise<{ status: string; id: string } | SyncFailure> {
	const answer = await call(fetcher, "/api/sync/announce", {
		method: "POST",
		body: JSON.stringify({ document, byteSize }),
	});
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return (await answer.json()) as { status: string; id: string };
}

/** `PUT /api/sync/documents/<id>`: the document's text, as UTF-8. */
export async function uploadText(
	fetcher: typeof fetch,
	id: string,
	text: string,
): Promise<true | SyncFailure> {
	const answer = await call(
		fetcher,
		`/api/sync/documents/${encodeURIComponent(id)}`,
		{
			method: "PUT",
			headers: { "content-type": "text/plain; charset=utf-8" },
			body: text,
		},
	);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return true;
}

/** `GET /api/sync/documents/<id>`: the text, or null when the call failed. */
export async function downloadText(
	fetcher: typeof fetch,
	id: string,
): Promise<string | null> {
	const answer = await call(
		fetcher,
		`/api/sync/documents/${encodeURIComponent(id)}`,
		{ method: "GET" },
	);
	if (isFailure(answer) || answer.status !== 200) return null;
	return await answer.text();
}
