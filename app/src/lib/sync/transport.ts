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
	/** The Account the session cookie is for: a pass checks it is still the one it ran for. */
	account: string;
};

/** When Plus ended, and until when the account's synced copy is kept (ticket 56). */
export type PlusEnded = { endedAt: number; keptUntil: number };

/** Why a call did not succeed, in the engine's terms rather than HTTP's. */
export type SyncFailure =
	| { kind: "offline" }
	| { kind: "signed-out" }
	/** `plusEnded` when Plus ran and ended, rather than never having run. */
	| { kind: "not-plus"; plusEnded?: PlusEnded }
	/** The server no longer takes this app's protocol: "Update Speeedy to keep syncing". */
	| { kind: "update" }
	/** The Account has not agreed to Sync, or has turned it off. */
	| { kind: "sync-off" }
	/** The session is now another Account's than the one the pass runs for. */
	| { kind: "account-changed" }
	| { kind: "error"; status: number; error: string };

/**
 * The protocol version every Sync call names (`x-sync-protocol`). The server takes this one
 * only; an older app gets 426 (`protocol_unsupported`). 3: every record on a device has an
 * owning Account, and every call that changes the account names the one it is for.
 */
export const SYNC_PROTOCOL = 3;

/** The server's 403 answers that mean something to the engine; any other is an error. */
const FORBIDDEN: Record<string, "not-plus" | "sync-off"> = {
	plus_inactive: "not-plus",
	sync_off: "sync-off",
};

/**
 * `account`: the Account the pass runs for (`x-sync-account`). The server refuses the call
 * with 409 `account_changed` when the session is another's, before it reads or writes.
 */
async function call(
	fetcher: typeof fetch,
	path: string,
	init: RequestInit,
	account?: string,
): Promise<Response | SyncFailure> {
	try {
		// Asserted, not annotated: the Worker's own RequestInit (its tests run this file
		// against the real handlers) has no `credentials`.
		return await fetcher(path, {
			...init,
			credentials: "same-origin",
			headers: {
				"content-type": "application/json",
				"x-sync-protocol": String(SYNC_PROTOCOL),
				...(account === undefined ? {} : { "x-sync-account": account }),
				...init.headers,
			},
		} as RequestInit);
	} catch {
		return { kind: "offline" };
	}
}

/** The dates a `plus_inactive` answer carries, or undefined when they are missing or odd. */
export function plusEndedOf(body: {
	endedAt?: unknown;
	keptUntil?: unknown;
}): PlusEnded | undefined {
	const { endedAt, keptUntil } = body;
	return typeof endedAt === "number" &&
		Number.isFinite(endedAt) &&
		typeof keptUntil === "number" &&
		Number.isFinite(keptUntil)
		? { endedAt, keptUntil }
		: undefined;
}

async function failureOf(response: Response): Promise<SyncFailure> {
	if (response.status === 401) return { kind: "signed-out" };
	if (response.status === 426) return { kind: "update" };
	let error = "unknown";
	let body: { error?: unknown; endedAt?: unknown; keptUntil?: unknown } = {};
	try {
		body = (await response.json()) as typeof body;
		if (typeof body.error === "string") error = body.error;
	} catch {
		// A non-JSON body still means the call failed; the status is the useful part.
	}
	const forbidden = response.status === 403 ? FORBIDDEN[error] : undefined;
	if (forbidden === "not-plus") {
		const plusEnded = plusEndedOf(body);
		return plusEnded ? { kind: forbidden, plusEnded } : { kind: forbidden };
	}
	if (forbidden) return { kind: forbidden };
	if (response.status === 409 && error === "account_changed")
		return { kind: "account-changed" };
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

/** The Worker's own limit on pulls is 60 a minute, of up to 1,000 records of each kind. */
const MAX_PULL_PAGES = 60;

/**
 * `GET /api/sync/pull`: one page. A page that names no Account comes from a server older than
 * this app, and is an error rather than another Account.
 */
export async function pullSync(
	fetcher: typeof fetch,
	cursor: string | null,
	limit?: number,
	account?: string,
): Promise<PullPage | SyncFailure> {
	const query = new URLSearchParams();
	if (cursor) query.set("cursor", cursor);
	if (limit) query.set("limit", String(limit));
	const path = `/api/sync/pull${query.size > 0 ? `?${query}` : ""}`;
	const answer = await call(fetcher, path, { method: "GET" }, account);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	const page = (await answer.json()) as PullPage;
	if (typeof page.account !== "string" || page.account === "")
		return { kind: "error", status: answer.status, error: "no_account" };
	return page;
}

/** The copy of each record read last: one that changed while the pages were read comes twice. */
const latest = <T extends { id: string }>(earlier: T[], later: T[]): T[] => [
	...new Map([...earlier, ...later].map((each) => [each.id, each])).values(),
];

/**
 * Every page of the account's state, oldest first. The merge takes what it is given for the
 * whole account, so anything less is a failure: pages left unread, a page of another
 * Account's, or one of another server copy (Sync was turned off and on meanwhile).
 */
export async function pullAll(
	fetcher: typeof fetch,
	cursor: string | null,
	pages = MAX_PULL_PAGES,
): Promise<PullPage | SyncFailure> {
	const first = await pullSync(fetcher, cursor);
	if (isSyncFailure(first)) return first;
	const state: PullPage = { ...first };
	for (let page = 1; page < pages && state.hasMore; page++) {
		const next = await pullSync(
			fetcher,
			state.cursor,
			undefined,
			first.account,
		);
		if (isSyncFailure(next)) return next;
		if (next.account !== first.account) return { kind: "account-changed" };
		if (next.generation !== first.generation)
			return { kind: "error", status: 200, error: "wiped" };
		const deleted = new Set(next.tombstones.map((each) => each.id));
		state.documents = latest(
			state.documents.filter((each) => !deleted.has(each.id)),
			next.documents,
		);
		state.tombstones = latest(state.tombstones, next.tombstones);
		state.sessions = latest(state.sessions, next.sessions);
		state.settings = { ...state.settings, ...next.settings };
		state.dailyGoalChanges = latest(
			state.dailyGoalChanges,
			next.dailyGoalChanges,
		);
		state.trainingResults = latest(state.trainingResults, next.trainingResults);
		state.cursor = next.cursor;
		state.hasMore = next.hasMore;
		state.usedBytes = next.usedBytes;
	}
	if (state.hasMore) return { kind: "error", status: 200, error: "incomplete" };
	return state;
}

export async function pushSync(
	fetcher: typeof fetch,
	push: Push,
	account: string,
): Promise<
	{ cursor: string; refused: Refusal[]; leftOut: string[] } | SyncFailure
> {
	const answer = await call(
		fetcher,
		"/api/sync/push",
		{ method: "POST", body: JSON.stringify(push) },
		account,
	);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	const body = (await answer.json()) as {
		cursor: string;
		refused: Refusal[];
		leftOut?: unknown;
	};
	// `leftOut`: the Custom Theme keys a cap kept out. A Worker from before it names none.
	const leftOut = Array.isArray(body.leftOut)
		? body.leftOut.filter((key): key is string => typeof key === "string")
		: [];
	return { cursor: body.cursor, refused: body.refused, leftOut };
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
	account: string,
): Promise<{ status: string; id: string } | SyncFailure> {
	const answer = await call(
		fetcher,
		"/api/sync/announce",
		{ method: "POST", body: JSON.stringify({ document, byteSize }) },
		account,
	);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return (await answer.json()) as { status: string; id: string };
}

/**
 * `PUT /api/sync/documents/<id>`: the document's text, the Document as JSON (the backup
 * file's shape). JSON too because the same-site guard refuses any other body.
 */
export async function uploadText(
	fetcher: typeof fetch,
	id: string,
	text: string,
	account: string,
): Promise<true | SyncFailure> {
	const answer = await call(
		fetcher,
		`/api/sync/documents/${encodeURIComponent(id)}`,
		{ method: "PUT", body: text },
		account,
	);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	return true;
}

/** `GET /api/sync/documents/<id>`: the text, or why the call failed. */
export async function downloadText(
	fetcher: typeof fetch,
	id: string,
	account: string,
	signal?: AbortSignal,
): Promise<string | SyncFailure> {
	const answer = await call(
		fetcher,
		`/api/sync/documents/${encodeURIComponent(id)}`,
		{ method: "GET", ...(signal ? { signal } : {}) },
		account,
	);
	if (isFailure(answer)) return answer;
	if (answer.status !== 200) return failureOf(answer);
	try {
		return await answer.text();
	} catch {
		return { kind: "offline" };
	}
}

/** The Account's answer to the Sync consent screen: none until it has been shown and answered. */
export type Consent = "on" | "off" | null;

/**
 * Whether Sync may run for the signed-in Account: its plan includes Sync, its answer, and
 * which Account it is.
 */
export type SyncStatus = {
	sync: boolean;
	consent: Consent;
	account: string;
	/** Plus ran and ended: Sync is paused, and the synced copy is kept until then. */
	plusEnded?: PlusEnded;
};

/** `GET /api/sync/consent`: one request tells the app whether to start Sync or to ask. */
export async function readConsent(
	fetcher: typeof fetch,
): Promise<SyncStatus | "signed-out" | "failed"> {
	const answer = await call(fetcher, "/api/sync/consent", { method: "GET" });
	if (isFailure(answer)) return "failed";
	if (answer.status === 401) return "signed-out";
	if (answer.status !== 200) return "failed";
	try {
		const { consent, sync, account, plusEnded } = (await answer.json()) as {
			consent?: unknown;
			sync?: unknown;
			account?: unknown;
			plusEnded?: unknown;
		};
		if (typeof sync !== "boolean" || typeof account !== "string" || !account)
			return "failed";
		if (consent !== "on" && consent !== "off" && consent !== null)
			return "failed";
		const ended =
			typeof plusEnded === "object" && plusEnded !== null
				? plusEndedOf(plusEnded)
				: undefined;
		return ended
			? { sync, consent, account, plusEnded: ended }
			: { sync, consent, account };
	} catch {
		return "failed";
	}
}

/** `POST /api/sync/consent`: true once the Account holds the answer. */
export async function saveConsent(
	fetcher: typeof fetch,
	consent: "on" | "off",
	/** The Account whose screen it was answered on. The Worker refuses any other. */
	account: string,
): Promise<boolean> {
	const answer = await call(
		fetcher,
		"/api/sync/consent",
		{ method: "POST", body: JSON.stringify({ consent }) },
		account,
	);
	return !isFailure(answer) && answer.status === 200;
}
