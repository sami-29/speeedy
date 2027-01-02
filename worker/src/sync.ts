import {
	DELETED_THEME,
	hasFeature,
	hashDocument,
	isDeletedTheme,
	isTextSpeedPair,
	limit,
	RETYPE_PLACE_KEY_PREFIX,
	THEME_KEY_PREFIX,
	validateDocument,
} from "@speeedy/contracts";
import {
	canonicalJson,
	claimsSetting,
	type DailyGoalChange,
	isPushableSetting,
	isRetypePlaceSetting,
	isThemeSetting,
	MAX_TITLE_LENGTH,
	mergeDocument,
	mergeInsertOnce,
	mergeSession,
	mergeSettings,
	mergeTombstone,
	type Refusal,
	type SettingEntry,
	type SyncDocument,
	type SyncSession,
	type SyncTombstone,
	type TrainingResult,
	textSpeedFields,
} from "@speeedy/sync";
import {
	type AccountEnv,
	accountR2Prefix,
	type ExportSource,
	purgeR2Prefix,
} from "./account";
import { clock, requireSession } from "./auth";
import { entitlementOf, plusEnded } from "./billing/entitlement";
import { readJson } from "./body";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";

/**
 * The Sync protocol version, and the only one accepted. 3: an app that keeps each record's
 * owning Account and names the Account a pass is for. An older app merges without either, so
 * it gets 426 until it updates.
 */
export const SYNC_PROTOCOL_CURRENT = 3;
const SUPPORTED_PROTOCOLS = new Set([3]);
const MAX_PUSH_BYTES = 1_000_000;
const MAX_ANNOUNCE_BYTES = 16_384;

/**
 * Announces an Account may have waiting for their text.
 * An honest client uploads each text right after announcing it, so only a few ever wait;
 * the cap bounds the rows the text limiter's 120 a minute could otherwise leave behind.
 */
export const MAX_PENDING_ANNOUNCES = 100;

/** An announce older than this no longer counts against the cap; the daily sweep removes it. */
const PENDING_WINDOW_MS = 60 * 60_000;
/** Records of each kind in one page of a pull: a long history takes a few, not dozens. */
const PULL_PAGE_MAX = 1000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_HASH = /^[0-9a-f]{64}$/;

/**
 * Live Custom Themes an Account may hold (ticket 98). A device saves 20 at most, but every
 * device's are kept: the cap is far above what reading on a few devices ever makes, and only
 * stops a client filling the table. Past it, a new theme stays on the device it was made on,
 * and the push answer names it in `leftOut`; edits and deletes of themes the Account holds, and
 * every other record, still sync.
 */
export const MAX_LIVE_THEMES = 200;
/**
 * Deleted markers an Account may hold, counted apart from live themes: a delete stays as a
 * marker for good, so they would otherwise use up the live cap over the years. Deleting a theme
 * the Account holds always lands; only a marker for a theme it never held counts here.
 */
export const MAX_DELETED_THEMES = 2_000;
/** What a deleted marker's row holds, as `JSON.stringify` writes `DELETED_THEME`. */
const DELETED_JSON = JSON.stringify(DELETED_THEME);
/** The end of the Custom Theme keys: `customTheme:` up to, not including, `customTheme;`. */
const THEME_KEYS_TO = `${THEME_KEY_PREFIX.slice(0, -1)};`;
/**
 * Typing place keys an Account may hold (ticket 124). Past it a new place stays on the device
 * it was typed on and the push answer names it in `leftOut`; edits and deletes of places the
 * Account holds, and every other record, still sync.
 */
export const MAX_RETYPE_PLACES = 1_000;
/** The end of the typing place keys: `retypePlace:` up to, not including, `retypePlace;`. */
const RETYPE_KEYS_TO = `${RETYPE_PLACE_KEY_PREFIX.slice(0, -1)};`;

/** Generation-scoped R2 prefix so a post-wipe re-sync cannot be deleted by an old wipe purge. */
export const generationR2Prefix = (accountId: string, generation: string) =>
	`${accountR2Prefix(accountId)}${generation}/`;

export const documentR2Key = (
	accountId: string,
	generation: string,
	docId: string,
) => `${generationR2Prefix(accountId, generation)}${docId}.json`;

/** Reads a request body as bytes, cancelling and returning null if it exceeds `maxBytes`. */
async function readCappedBytes(
	request: Request,
	maxBytes: number,
): Promise<Uint8Array | null> {
	const declared = request.headers.get("content-length");
	if (declared !== null) {
		const n = Number(declared);
		if (Number.isFinite(n) && n > maxBytes) return null;
	}
	if (!request.body) return new Uint8Array(0);
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value || value.byteLength === 0) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

function checkProtocol(request: Request): Response | null {
	const raw = request.headers.get("x-sync-protocol");
	const version = raw === null ? Number.NaN : Number(raw);
	if (!Number.isInteger(version) || !SUPPORTED_PROTOCOLS.has(version)) {
		return json(426, {
			error: "protocol_unsupported",
			current: SYNC_PROTOCOL_CURRENT,
			supported: [...SUPPORTED_PROTOCOLS],
		});
	}
	return null;
}

interface SyncGateOk {
	ok: true;
	accountId: string;
	cookie: string;
	maxTotalBytes: number;
	maxDocBytes: number;
	now: number;
}

/**
 * Which per-Account limit a route counts against. Texts (announce, upload, download) have
 * their own, higher one: a First sync sends one announce and one upload per document. The
 * storage quota does not bound these requests by itself: a pending announce costs no quota.
 * What bounds them is `MAX_PENDING_ANNOUNCES`, the quota check before an upload reads its
 * body, and dropping an announce whose upload could not go live. Pulls have their own too: a
 * long history takes several pages a pass, which would leave no room to push its deletes.
 */
type SyncLimit = "records" | "texts" | "pulls";

/**
 * The Account a call is for (`x-sync-account`): the one the pass's pull answered for. A call
 * that changes the account must name it, and any call that names another Account than the
 * session's is refused with 409 `account_changed` before anything is read or written, so a
 * sign-in elsewhere mid-pass moves no reader's records into another's account (security Gate
 * of issue 112, M1).
 */
type NamedAccount = "required" | "checked";

/**
 * The checks every Sync route runs: same site, protocol, a session, the Account the call
 * names, Plus, and (unless `needsConsent` is false, as for turning Sync off) the Account's
 * consent to Sync.
 */
async function gateSync(
	request: Request,
	env: AccountEnv,
	mutating: boolean,
	needsConsent = true,
	counts: SyncLimit = "records",
	named: NamedAccount = "checked",
): Promise<SyncGateOk | { ok: false; response: Response }> {
	if (mutating) {
		const refused = refuseCrossSite(request);
		if (refused) return { ok: false, response: refused };
	} else if (request.headers.get("sec-fetch-site") === "cross-site") {
		return { ok: false, response: json(403, { error: "cross_site" }) };
	}
	const protoErr = checkProtocol(request);
	if (protoErr) return { ok: false, response: protoErr };
	const signedIn = await requireSession(request);
	if (!signedIn)
		return { ok: false, response: json(401, { error: "signed_out" }) };
	const wrongAccount = accountRefusal(request, signedIn.account.id, named);
	if (wrongAccount) return { ok: false, response: wrongAccount };
	const now = clock.now();
	const entitlement = await entitlementOf(env, signedIn.account.id, now);
	const account = entitlement ? { entitlement } : null;
	if (!hasFeature(account, "sync")) {
		// A paused Account learns when Plus ended and how long its synced copy is kept.
		const ended = await plusEnded(env, signedIn.account.id, now);
		return {
			ok: false,
			response: json(403, { error: "plus_inactive", ...ended }),
		};
	}
	if (needsConsent && (await consentOf(env, signedIn.account.id)) !== "on") {
		// Nothing is stored or served until the Account has agreed on the consent screen.
		return { ok: false, response: json(403, { error: "sync_off" }) };
	}
	const limiter = {
		records: env.SYNC_LIMITER,
		texts: env.SYNC_TEXT_LIMITER,
		pulls: env.SYNC_PULL_LIMITER,
	}[counts];
	const limited = await limiter.limit({ key: `sync:${signedIn.account.id}` });
	if (!limited.success) {
		return { ok: false, response: json(429, { error: "rate_limited" }) };
	}
	return {
		ok: true,
		accountId: signedIn.account.id,
		cookie: signedIn.cookie,
		maxTotalBytes: limit(account, "syncBytes"),
		maxDocBytes: limit(account, "syncDocumentBytes"),
		now,
	};
}

/**
 * SQL that holds only while the Account's answer to the consent screen is "on". Every Sync
 * write carries it in the same statement, so a write that passed the gate before a concurrent
 * "off" changes nothing once the withdrawal has committed (security review M1).
 */
const CONSENT_ON =
	"EXISTS (SELECT 1 FROM sync_consent WHERE account_id = ?1 AND consent = 'on')";

interface SyncAccountRow {
	generation: string;
	counter: number;
	used_bytes: number;
}

const READ_SYNC_ACCOUNT =
	"SELECT generation, counter, used_bytes FROM sync_accounts WHERE account_id = ?1";

async function ensureSyncAccount(
	env: Env,
	accountId: string,
): Promise<SyncAccountRow> {
	await env.DB.prepare(
		"INSERT OR IGNORE INTO sync_accounts (account_id, generation, counter, used_bytes) VALUES (?1, ?2, 0, 0)",
	)
		.bind(accountId, crypto.randomUUID())
		.run();
	const row = await env.DB.prepare(READ_SYNC_ACCOUNT)
		.bind(accountId)
		.first<SyncAccountRow>();
	if (!row) throw new Error("sync_accounts row missing");
	return row;
}

interface DocRow {
	id: string;
	content_hash: string;
	language: string;
	title: string;
	title_changed_at: number;
	language_override: string | null;
	language_override_changed_at: number;
	pos_block: number;
	pos_offset: number;
	progress: number;
	position_changed_at: number;
	wpm: number | null;
	wpm_changed_at: number;
	byte_size: number;
	status: string;
	seq: number;
}

function rowToDoc(row: DocRow): SyncDocument {
	return {
		id: row.id,
		contentHash: row.content_hash,
		language: row.language,
		title: row.title,
		titleChangedAt: row.title_changed_at,
		languageOverride: row.language_override,
		languageOverrideChangedAt: row.language_override_changed_at,
		position: { block: row.pos_block, offset: row.pos_offset },
		progress: row.progress,
		positionChangedAt: row.position_changed_at,
		...textSpeedFields(row.wpm, row.wpm_changed_at),
	};
}

interface SessionRow {
	id: string;
	document_id: string | null;
	date: string;
	started_at: number;
	active_ms: number;
	words_read: number;
	wpm: number;
	finished: number;
	language: string | null;
	language_changed_at: number | null;
}

function rowToSession(row: SessionRow): SyncSession {
	const out: SyncSession = {
		id: row.id,
		documentId: row.document_id,
		date: row.date,
		startedAt: row.started_at,
		activeMs: row.active_ms,
		wordsRead: row.words_read,
		wpm: row.wpm,
	};
	if (row.finished === 1) out.finished = true;
	if (row.language !== null) out.language = row.language;
	if (row.language_changed_at !== null)
		out.languageChangedAt = row.language_changed_at;
	return out;
}

function parseCursor(raw: string | null): {
	generation: string;
	counter: number;
} | null {
	if (!raw) return null;
	const dot = raw.lastIndexOf(".");
	if (dot <= 0) return null;
	const generation = raw.slice(0, dot);
	const counter = Number(raw.slice(dot + 1));
	if (!Number.isSafeInteger(counter) || counter < 0) return null;
	return { generation, counter };
}

const isFiniteNum = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v);

function validSyncDoc(doc: unknown): doc is SyncDocument {
	if (!doc || typeof doc !== "object") return false;
	const d = doc as Partial<SyncDocument>;
	return (
		typeof d.id === "string" &&
		SAFE_ID.test(d.id) &&
		typeof d.contentHash === "string" &&
		SAFE_HASH.test(d.contentHash) &&
		typeof d.title === "string" &&
		d.title.trim().length > 0 &&
		d.title.length <= MAX_TITLE_LENGTH &&
		typeof d.language === "string" &&
		d.language.length > 0 &&
		d.language.length <= 35 &&
		isFiniteNum(d.titleChangedAt) &&
		(d.languageOverride === null ||
			(typeof d.languageOverride === "string" &&
				d.languageOverride.length <= 35)) &&
		isFiniteNum(d.languageOverrideChangedAt) &&
		typeof d.position === "object" &&
		d.position !== null &&
		Number.isSafeInteger(d.position.block) &&
		d.position.block >= 0 &&
		Number.isSafeInteger(d.position.offset) &&
		d.position.offset >= 0 &&
		isFiniteNum(d.progress) &&
		d.progress >= 0 &&
		d.progress <= 1 &&
		isFiniteNum(d.positionChangedAt) &&
		// Both left out by an app from before Text Speeds: the stored speed stays.
		isTextSpeedPair(d.wpm, d.wpmChangedAt)
	);
}

function validTombstone(t: unknown): t is SyncTombstone {
	if (!t || typeof t !== "object") return false;
	const x = t as Partial<SyncTombstone>;
	return (
		typeof x.id === "string" &&
		SAFE_ID.test(x.id) &&
		typeof x.contentHash === "string" &&
		SAFE_HASH.test(x.contentHash) &&
		isFiniteNum(x.deletedAt)
	);
}

function validSession(s: unknown): s is SyncSession {
	if (!s || typeof s !== "object") return false;
	const x = s as Partial<SyncSession>;
	return (
		typeof x.id === "string" &&
		SAFE_ID.test(x.id) &&
		(x.documentId === null ||
			(typeof x.documentId === "string" && SAFE_ID.test(x.documentId))) &&
		typeof x.date === "string" &&
		/^\d{4}-\d{2}-\d{2}$/.test(x.date) &&
		isFiniteNum(x.startedAt) &&
		isFiniteNum(x.activeMs) &&
		x.activeMs >= 0 &&
		Number.isSafeInteger(x.wordsRead) &&
		(x.wordsRead as number) >= 0 &&
		isFiniteNum(x.wpm) &&
		x.wpm >= 0 &&
		(x.language === undefined ||
			(typeof x.language === "string" &&
				x.language.length > 0 &&
				x.language.length <= 35)) &&
		(x.languageChangedAt === undefined ||
			(isFiniteNum(x.languageChangedAt) && x.languageChangedAt >= 0))
	);
}

function validGoalChange(g: unknown): g is DailyGoalChange {
	if (!g || typeof g !== "object") return false;
	const x = g as Partial<DailyGoalChange>;
	return (
		typeof x.id === "string" &&
		SAFE_ID.test(x.id) &&
		Number.isSafeInteger(x.minutes) &&
		(x.minutes as number) >= 1 &&
		(x.minutes as number) <= 1440 &&
		typeof x.effectiveDate === "string" &&
		/^\d{4}-\d{2}-\d{2}$/.test(x.effectiveDate) &&
		isFiniteNum(x.changedAt)
	);
}

function validTrainingResult(t: unknown): t is TrainingResult {
	if (!t || typeof t !== "object") return false;
	const x = t as Partial<TrainingResult>;
	return (
		typeof x.id === "string" &&
		SAFE_ID.test(x.id) &&
		typeof x.kind === "string" &&
		x.kind.length > 0 &&
		x.kind.length <= 100 &&
		isFiniteNum(x.completedAt) &&
		typeof x.scores === "object" &&
		x.scores !== null &&
		!Array.isArray(x.scores) &&
		Object.values(x.scores).every(isFiniteNum)
	);
}

/** `GET /api/sync/pull?cursor=<gen>.<seq>&limit=<n>` */
async function pull(request: Request, env: AccountEnv): Promise<Response> {
	const gate = await gateSync(request, env, false, true, "pulls");
	if (!gate.ok) return gate.response;
	const { accountId, cookie } = gate;
	const url = new URL(request.url);
	const parsed = parseCursor(url.searchParams.get("cursor"));
	const rawLimit = Number(url.searchParams.get("limit"));
	const pageLimit =
		Number.isSafeInteger(rawLimit) && rawLimit > 0
			? Math.min(rawLimit, PULL_PAGE_MAX)
			: PULL_PAGE_MAX;

	const { generation } = await ensureSyncAccount(env, accountId);
	const reset = parsed?.generation !== generation;
	const afterSeq = reset || !parsed ? 0 : parsed.counter;
	const page = (columns: string, table: string, live = "") =>
		env.DB.prepare(
			`SELECT ${columns} FROM ${table}
			 WHERE account_id = ?1 ${live} AND seq > ?2 ORDER BY seq ASC LIMIT ?3`,
		).bind(accountId, afterSeq, pageLimit + 1);
	// The counter and the rows are one moment: a row saved between two reads would be numbered
	// past the counter and left out, as if the account no longer held it (security review of
	// ticket 56, M1).
	const [account, ...read] = await env.DB.batch([
		env.DB.prepare(READ_SYNC_ACCOUNT).bind(accountId),
		page("*", "sync_documents", "AND status = 'live'"),
		page("id, content_hash, deleted_at, seq", "sync_tombstones"),
		page("*", "sync_sessions"),
		page("key, value_json, changed_at, seq", "sync_settings"),
		page("id, minutes, effective_date, changed_at, seq", "sync_daily_goals"),
		page("id, kind, completed_at, scores_json, seq", "sync_training_results"),
	]);
	const state = (account as D1Result<SyncAccountRow>).results[0];
	// Wiped since the cursor was read against it: the next pull starts from the new copy.
	if (!state || state.generation !== generation)
		return json(503, { error: "sync_busy" }, { "set-cookie": cookie });
	const [docs, tombs, sess, sets, goals, train] = read as [
		D1Result<DocRow>,
		D1Result<{
			id: string;
			content_hash: string;
			deleted_at: number;
			seq: number;
		}>,
		D1Result<SessionRow & { seq: number }>,
		D1Result<{
			key: string;
			value_json: string;
			changed_at: number;
			seq: number;
		}>,
		D1Result<{
			id: string;
			minutes: number;
			effective_date: string;
			changed_at: number;
			seq: number;
		}>,
		D1Result<{
			id: string;
			kind: string;
			completed_at: number;
			scores_json: string;
			seq: number;
		}>,
	];

	// When any table is truncated, cap the page at the minimum last-included seq across all
	// truncated tables so no table's remaining rows are ever skipped by a higher seq in another.
	const allTables: { seq: number }[][] = [
		docs.results,
		tombs.results,
		sess.results,
		sets.results,
		goals.results,
		train.results,
	];
	const truncatedLastSeqs = allTables
		.filter((rows) => rows.length > pageLimit)
		.map((rows) => rows[pageLimit - 1]?.seq ?? afterSeq);
	const hasMore = truncatedLastSeqs.length > 0;
	const cutoffSeq = hasMore ? Math.min(...truncatedLastSeqs) : state.counter;

	const withinCutoff = <T extends { seq: number }>(rows: T[]) =>
		rows.slice(0, pageLimit).filter((r) => r.seq <= cutoffSeq);

	const sliceDocs = withinCutoff(docs.results);
	const sliceTombs = withinCutoff(tombs.results);
	const sliceSess = withinCutoff(sess.results);
	const sliceSets = withinCutoff(sets.results);
	const sliceGoals = withinCutoff(goals.results);
	const sliceTrain = withinCutoff(train.results);

	const settings: Record<string, SettingEntry> = {};
	for (const r of sliceSets) {
		settings[r.key] = {
			value: JSON.parse(r.value_json),
			changedAt: r.changed_at,
		};
	}

	return json(
		200,
		{
			generation: state.generation,
			cursor: `${state.generation}.${cutoffSeq}`,
			reset,
			hasMore,
			usedBytes: state.used_bytes,
			// Whose session this is: a tab still on another Account stops before it merges.
			account: accountId,
			documents: sliceDocs.map(rowToDoc),
			tombstones: sliceTombs.map(
				(r): SyncTombstone => ({
					id: r.id,
					contentHash: r.content_hash,
					deletedAt: r.deleted_at,
				}),
			),
			sessions: sliceSess.map(rowToSession),
			settings,
			dailyGoalChanges: sliceGoals.map(
				(r): DailyGoalChange => ({
					id: r.id,
					minutes: r.minutes,
					effectiveDate: r.effective_date,
					changedAt: r.changed_at,
				}),
			),
			trainingResults: sliceTrain.map(
				(r): TrainingResult => ({
					id: r.id,
					kind: r.kind,
					completedAt: r.completed_at,
					scores: JSON.parse(r.scores_json) as Record<string, number>,
				}),
			),
		},
		{ "set-cookie": cookie },
	);
}

/** `POST /api/sync/announce`: checks 100 MB doc cap, duplicate contentHash, and 1 GB cap. */
async function announce(request: Request, env: AccountEnv): Promise<Response> {
	const gate = await gateSync(request, env, true, true, "texts", "required");
	if (!gate.ok) return gate.response;
	const { accountId, cookie, maxTotalBytes, maxDocBytes, now } = gate;
	const body = (await readJson(request, MAX_ANNOUNCE_BYTES)) as
		| { document?: unknown; byteSize?: unknown }
		| undefined;
	const doc = body?.document;
	const byteSize = body?.byteSize;
	if (
		!validSyncDoc(doc) ||
		typeof byteSize !== "number" ||
		!Number.isSafeInteger(byteSize) ||
		byteSize <= 0
	) {
		return json(400, { error: "invalid_request" });
	}
	if (byteSize > maxDocBytes) {
		return json(413, { error: "document_too_large" }, { "set-cookie": cookie });
	}

	const state = await ensureSyncAccount(env, accountId);

	const twin = await env.DB.prepare(
		"SELECT id FROM sync_documents WHERE account_id = ?1 AND content_hash = ?2 AND status = 'live' LIMIT 1",
	)
		.bind(accountId, doc.contentHash)
		.first<{ id: string }>();
	if (twin) {
		return json(
			200,
			{ status: "exists", existingId: twin.id },
			{ "set-cookie": cookie },
		);
	}

	const sameId = await env.DB.prepare(
		"SELECT id, content_hash, status FROM sync_documents WHERE account_id = ?1 AND id = ?2",
	)
		.bind(accountId, doc.id)
		.first<{ id: string; content_hash: string; status: string }>();
	if (sameId && sameId.content_hash !== doc.contentHash) {
		return json(
			409,
			{ error: "id_conflict", existingId: sameId.id },
			{ "set-cookie": cookie },
		);
	}

	if (state.used_bytes + byteSize > maxTotalBytes) {
		return json(413, { error: "library_full" }, { "set-cookie": cookie });
	}

	// Announced again, a waiting one keeps its row; a new one needs room among the waiting.
	if (sameId?.status !== "pending") {
		const waiting = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sync_documents WHERE account_id = ?1 AND status = 'pending' AND announced_at > ?2",
		)
			.bind(accountId, now - PENDING_WINDOW_MS)
			.first<{ n: number }>();
		if ((waiting?.n ?? 0) >= MAX_PENDING_ANNOUNCES) {
			return json(429, { error: "too_many_pending" }, { "set-cookie": cookie });
		}
	}

	const announced = await env.DB.prepare(
		`INSERT INTO sync_documents (
		   account_id, id, content_hash, language, title, title_changed_at,
		   language_override, language_override_changed_at,
		   pos_block, pos_offset, progress, position_changed_at,
		   wpm, wpm_changed_at,
		   byte_size, status, announced_at, seq
		 ) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?15, ?16, ?13, 'pending', ?14, 0
		 WHERE ${CONSENT_ON}
		 ON CONFLICT (account_id, id) DO UPDATE SET
		   byte_size = excluded.byte_size, announced_at = excluded.announced_at
		 WHERE sync_documents.status = 'pending' AND sync_documents.content_hash = excluded.content_hash`,
	)
		.bind(
			accountId,
			doc.id,
			doc.contentHash,
			doc.language,
			doc.title,
			doc.titleChangedAt,
			doc.languageOverride,
			doc.languageOverrideChangedAt,
			doc.position.block,
			doc.position.offset,
			doc.progress,
			doc.positionChangedAt,
			byteSize,
			now,
			doc.wpm ?? null,
			doc.wpmChangedAt ?? 0,
		)
		.run();
	if (
		(announced.meta.changes ?? 0) === 0 &&
		!(await consentIsOn(env, accountId))
	) {
		return json(403, { error: "sync_off" }, { "set-cookie": cookie });
	}

	return json(200, { status: "upload", id: doc.id }, { "set-cookie": cookie });
}

/** `PUT /api/sync/documents/<id>`: validates Document + shared hashDocument, writes R2, commits go-live. */
async function uploadDocument(
	request: Request,
	env: AccountEnv,
	docId: string,
): Promise<Response> {
	const gate = await gateSync(request, env, true, true, "texts", "required");
	if (!gate.ok) return gate.response;
	const { accountId, cookie, maxTotalBytes, maxDocBytes } = gate;
	if (!SAFE_ID.test(docId)) return json(400, { error: "invalid_request" });
	if (!env.SYNC_BUCKET) return json(503, { error: "sync_unavailable" });

	const stateBefore = await ensureSyncAccount(env, accountId);
	const pending = await env.DB.prepare(
		"SELECT content_hash, status, byte_size FROM sync_documents WHERE account_id = ?1 AND id = ?2",
	)
		.bind(accountId, docId)
		.first<{ content_hash: string; status: string; byte_size: number }>();
	if (!pending) return json(404, { error: "not_announced" });
	if (pending.status === "live") {
		return json(
			200,
			{ ok: true, cursor: `${stateBefore.generation}.${stateBefore.counter}` },
			{ "set-cookie": cookie },
		);
	}

	// An announce that no longer fits is refused before its body is read, and forgotten, so
	// the same upload cannot be sent at it again.
	if (stateBefore.used_bytes + pending.byte_size > maxTotalBytes) {
		await forgetPending(env, accountId, docId);
		return json(413, { error: "library_full" }, { "set-cookie": cookie });
	}

	// The body is read no further than the size announced, which the quota above was checked
	// against. Any upload that is not the announced text forgets the announce.
	const refuse = async (status: number, error: string) => {
		await forgetPending(env, accountId, docId);
		return json(status, { error }, { "set-cookie": cookie });
	};
	const rawBytes = await readCappedBytes(
		request,
		Math.min(maxDocBytes, pending.byte_size),
	);
	if (rawBytes === null) return refuse(413, "document_too_large");
	if (rawBytes.byteLength === 0) return refuse(400, "invalid_document");
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(rawBytes));
	} catch {
		return refuse(400, "invalid_document");
	}
	const checked = validateDocument(parsed);
	if (!checked.ok) return refuse(400, "invalid_document");

	// Shared content hash from @speeedy/contracts (same function the device runs).
	const computedHash = await hashDocument(checked.document);
	if (computedHash !== pending.content_hash)
		return refuse(400, "hash_mismatch");

	const key = documentR2Key(accountId, stateBefore.generation, docId);
	await env.SYNC_BUCKET.put(key, rawBytes, {
		httpMetadata: { contentType: "application/json; charset=utf-8" },
	});

	// Atomic go-live + 1 GB meter + duplicate-hash guard (C1, L1):
	// Statement 1 promotes the document ONLY if still pending, within 1 GB, generation unchanged,
	// and no live twin with the same content_hash exists. Statement 2 bumps used_bytes & counter
	// ONLY if Statement 1 promoted the row to live at `counter + 1`.
	const [promoted] = await env.DB.batch([
		env.DB.prepare(
			`UPDATE sync_documents
			 SET status = 'live', byte_size = ?3,
			     seq = (SELECT counter + 1 FROM sync_accounts WHERE account_id = ?1)
			 WHERE account_id = ?1 AND id = ?2 AND status = 'pending'
			   AND EXISTS (
			     SELECT 1 FROM sync_accounts
			     WHERE account_id = ?1 AND generation = ?6 AND used_bytes + ?3 <= ?4
			   )
			   AND NOT EXISTS (
			     SELECT 1 FROM sync_documents
			     WHERE account_id = ?1 AND content_hash = ?5 AND status = 'live'
			   )
			   AND ${CONSENT_ON}`,
		).bind(
			accountId,
			docId,
			rawBytes.byteLength,
			maxTotalBytes,
			pending.content_hash,
			stateBefore.generation,
		),
		env.DB.prepare(
			`UPDATE sync_accounts
			 SET used_bytes = used_bytes + ?2, counter = counter + 1
			 WHERE account_id = ?1
			   AND EXISTS (
			     SELECT 1 FROM sync_documents
			     WHERE account_id = ?1 AND id = ?3 AND status = 'live' AND seq = sync_accounts.counter + 1
			   )`,
		).bind(accountId, rawBytes.byteLength, docId),
	]);

	if ((promoted?.meta.changes ?? 0) === 0) {
		// H1: If a concurrent duplicate PUT already made this exact docId live, keep R2 intact!
		const nowRow = await env.DB.prepare(
			"SELECT status FROM sync_documents WHERE account_id = ?1 AND id = ?2",
		)
			.bind(accountId, docId)
			.first<{ status: string }>();
		if (nowRow?.status === "live") {
			const latest = await ensureSyncAccount(env, accountId);
			return json(
				200,
				{ ok: true, cursor: `${latest.generation}.${latest.counter}` },
				{ "set-cookie": cookie },
			);
		}
		// Losing racer filled the 1 GB cap, a twin went live, or Sync was turned off: delete our
		// R2 object immediately, and the announce with it, so it cannot be uploaded again.
		await env.SYNC_BUCKET.delete(key).catch(() => {});
		await forgetPending(env, accountId, docId);
		if (!(await consentIsOn(env, accountId))) {
			return json(403, { error: "sync_off" }, { "set-cookie": cookie });
		}
		return json(413, { error: "library_full" }, { "set-cookie": cookie });
	}

	const stateAfter = await ensureSyncAccount(env, accountId);
	return json(
		200,
		{ ok: true, cursor: `${stateAfter.generation}.${stateAfter.counter}` },
		{ "set-cookie": cookie },
	);
}

/** `GET /api/sync/documents/<id>`: serves R2 object only when a live D1 row exists. */
async function downloadDocument(
	request: Request,
	env: AccountEnv,
	docId: string,
): Promise<Response> {
	const gate = await gateSync(request, env, false, true, "texts");
	if (!gate.ok) return gate.response;
	const { accountId, cookie } = gate;
	if (!SAFE_ID.test(docId)) return json(400, { error: "invalid_request" });
	if (!env.SYNC_BUCKET) return json(503, { error: "sync_unavailable" });

	const state = await ensureSyncAccount(env, accountId);
	const live = await env.DB.prepare(
		"SELECT 1 FROM sync_documents WHERE account_id = ?1 AND id = ?2 AND status = 'live'",
	)
		.bind(accountId, docId)
		.first();
	if (!live) return notFound();

	const object = await env.SYNC_BUCKET.get(
		documentR2Key(accountId, state.generation, docId),
	);
	if (!object) return notFound();

	return new Response(object.body, {
		status: 200,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"set-cookie": cookie,
		},
	});
}

/** `POST /api/sync/push`: merges metadata, tombstones, sessions, settings, goals, and training. */
async function push(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const gate = await gateSync(request, env, true, true, "records", "required");
	if (!gate.ok) return gate.response;
	const { accountId, cookie } = gate;

	const body = (await readJson(request, MAX_PUSH_BYTES)) as
		| {
				documents?: unknown[];
				tombstones?: unknown[];
				sessions?: unknown[];
				settings?: Record<string, unknown>;
				dailyGoalChanges?: unknown[];
				trainingResults?: unknown[];
		  }
		| undefined;
	if (!body || typeof body !== "object")
		return json(400, { error: "invalid_request" });

	// M1: Validate every incoming record up front before touching D1.
	const rawDocs = body.documents ?? [];
	const rawTombs = body.tombstones ?? [];
	const rawSess = body.sessions ?? [];
	const rawGoals = body.dailyGoalChanges ?? [];
	const rawTrain = body.trainingResults ?? [];
	if (
		!Array.isArray(rawDocs) ||
		!Array.isArray(rawTombs) ||
		!Array.isArray(rawSess) ||
		!Array.isArray(rawGoals) ||
		!Array.isArray(rawTrain) ||
		!rawDocs.every(validSyncDoc) ||
		!rawTombs.every(validTombstone) ||
		!rawSess.every(validSession) ||
		!rawGoals.every(validGoalChange) ||
		!rawTrain.every(validTrainingResult)
	) {
		return json(400, { error: "invalid_request" });
	}

	const state = await ensureSyncAccount(env, accountId);
	const statements: D1PreparedStatement[] = [];
	const r2ToDelete: string[] = [];
	const refused: Refusal[] = [];
	/** New Custom Themes past a cap, and the statement that would have added each. */
	const leftOut: string[] = [];
	const capped = new Map<number, string>();

	// M3: Guard every write against a concurrent wipe by checking `sync_accounts.generation = ?`,
	// and against a concurrent "off" by checking the consent in the same statement.
	const sameGen = `EXISTS (SELECT 1 FROM sync_accounts WHERE account_id = ?1 AND generation = ?2) AND ${CONSENT_ON}`;
	const bumpSeq = () =>
		statements.push(
			env.DB.prepare(
				`UPDATE sync_accounts SET counter = counter + 1 WHERE account_id = ?1 AND generation = ?2 AND ${CONSENT_ON}`,
			).bind(accountId, state.generation),
		);
	const curSeqSub = "(SELECT counter FROM sync_accounts WHERE account_id = ?1)";

	// C2: Deduplicate incoming tombstones by `id` before processing.
	const dedupedTombs = new Map<string, SyncTombstone>();
	for (const tomb of rawTombs) {
		const prev = dedupedTombs.get(tomb.id);
		dedupedTombs.set(tomb.id, prev ? mergeTombstone(prev, tomb) : tomb);
	}

	let deletedAnyDoc = false;
	for (const tomb of dedupedTombs.values()) {
		const existingTomb = await env.DB.prepare(
			"SELECT id, content_hash, deleted_at FROM sync_tombstones WHERE account_id = ?1 AND id = ?2",
		)
			.bind(accountId, tomb.id)
			.first<{ id: string; content_hash: string; deleted_at: number }>();
		const merged = existingTomb
			? mergeTombstone(
					{
						id: existingTomb.id,
						contentHash: existingTomb.content_hash,
						deletedAt: existingTomb.deleted_at,
					},
					tomb,
				)
			: tomb;
		bumpSeq();
		statements.push(
			env.DB.prepare(
				`INSERT INTO sync_tombstones (account_id, id, content_hash, deleted_at, seq)
				 SELECT ?1, ?3, ?4, ?5, ${curSeqSub} WHERE ${sameGen}
				 ON CONFLICT (account_id, id) DO UPDATE SET
				   content_hash = excluded.content_hash,
				   deleted_at = excluded.deleted_at,
				   seq = excluded.seq`,
			).bind(
				accountId,
				state.generation,
				merged.id,
				merged.contentHash,
				merged.deletedAt,
			),
		);

		const liveDoc = await env.DB.prepare(
			"SELECT content_hash, status FROM sync_documents WHERE account_id = ?1 AND id = ?2",
		)
			.bind(accountId, tomb.id)
			.first<{ content_hash: string; status: string }>();
		if (liveDoc && liveDoc.content_hash === tomb.contentHash) {
			statements.push(
				env.DB.prepare(
					`DELETE FROM sync_documents
					 WHERE account_id = ?1 AND id = ?3 AND content_hash = ?4 AND ${sameGen}`,
				).bind(accountId, state.generation, tomb.id, tomb.contentHash),
			);
			deletedAnyDoc = true;
			if (liveDoc.status === "live") {
				r2ToDelete.push(documentR2Key(accountId, state.generation, tomb.id));
			}
		}
	}

	// C2: Recompute `used_bytes` from live rows so duplicate/concurrent tombstones can never drain it.
	if (deletedAnyDoc) {
		statements.push(
			env.DB.prepare(
				`UPDATE sync_accounts
				 SET used_bytes = COALESCE(
				   (SELECT SUM(byte_size) FROM sync_documents WHERE account_id = ?1 AND status = 'live'),
				   0
				 )
				 WHERE account_id = ?1 AND generation = ?2 AND ${CONSENT_ON}`,
			).bind(accountId, state.generation),
		);
	}

	// 2. Document metadata merges (for existing live documents). Two copies of one ID in one
	// push merge first: both read the same stored row, so the second would undo the first.
	const docsById = new Map<string, SyncDocument>();
	for (const doc of rawDocs as SyncDocument[]) {
		const prev = docsById.get(doc.id);
		docsById.set(
			doc.id,
			prev?.contentHash === doc.contentHash ? mergeDocument(prev, doc) : doc,
		);
	}
	for (const doc of docsById.values()) {
		const existing = await env.DB.prepare(
			"SELECT * FROM sync_documents WHERE account_id = ?1 AND id = ?2 AND status = 'live'",
		)
			.bind(accountId, doc.id)
			.first<DocRow>();
		if (!existing) {
			const twin = await env.DB.prepare(
				"SELECT id FROM sync_documents WHERE account_id = ?1 AND content_hash = ?2 AND status = 'live' LIMIT 1",
			)
				.bind(accountId, doc.contentHash)
				.first<{ id: string }>();
			if (twin) refused.push({ id: doc.id, existingId: twin.id });
			continue;
		}
		if (existing.content_hash !== doc.contentHash) {
			refused.push({ id: doc.id, existingId: existing.id });
			continue;
		}
		const held = rowToDoc(existing);
		const merged = mergeDocument(held, doc);
		// Nothing changed: an older app sends every record that carries a speed on each pass,
		// and rewriting them would move every device's cursor for nothing.
		if (canonicalJson(merged) === canonicalJson(held)) continue;
		bumpSeq();
		statements.push(
			env.DB.prepare(
				`UPDATE sync_documents SET
				   title = ?4, title_changed_at = ?5,
				   language_override = ?6, language_override_changed_at = ?7,
				   pos_block = ?8, pos_offset = ?9, progress = ?10, position_changed_at = ?11,
				   wpm = ?12, wpm_changed_at = ?13,
				   seq = ${curSeqSub}
				 WHERE account_id = ?1 AND id = ?3 AND status = 'live' AND ${sameGen}`,
			).bind(
				accountId,
				state.generation,
				merged.id,
				merged.title,
				merged.titleChangedAt,
				merged.languageOverride,
				merged.languageOverrideChangedAt,
				merged.position.block,
				merged.position.offset,
				merged.progress,
				merged.positionChangedAt,
				merged.wpm ?? null,
				merged.wpmChangedAt ?? 0,
			),
		);
	}

	// 3. Sessions (localOnly sessions never enter the server).
	for (const sess of rawSess) {
		if (sess.localOnly === true) continue;
		const existing = await env.DB.prepare(
			"SELECT * FROM sync_sessions WHERE account_id = ?1 AND id = ?2",
		)
			.bind(accountId, sess.id)
			.first<SessionRow>();
		const merged = existing ? mergeSession(rowToSession(existing), sess) : sess;
		bumpSeq();
		statements.push(
			env.DB.prepare(
				`INSERT INTO sync_sessions (
				   account_id, id, document_id, date, started_at, active_ms,
				   words_read, wpm, finished, language, language_changed_at, seq
				 ) SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ${curSeqSub} WHERE ${sameGen}
				 ON CONFLICT (account_id, id) DO UPDATE SET
				   active_ms = excluded.active_ms, words_read = excluded.words_read,
				   wpm = excluded.wpm, finished = excluded.finished,
				   language = excluded.language,
				   language_changed_at = excluded.language_changed_at, seq = excluded.seq`,
			).bind(
				accountId,
				state.generation,
				merged.id,
				merged.documentId,
				merged.date,
				merged.startedAt,
				merged.activeMs,
				merged.wordsRead,
				merged.wpm,
				merged.finished ? 1 : 0,
				merged.language ?? null,
				merged.languageChangedAt ?? null,
			),
		);
	}

	// 4. Settings: the fixed keys that sync and Custom Themes, each only with a value of its
	// kind. A key that claims to be a theme is refused when it is not a valid one.
	if (body.settings && typeof body.settings === "object") {
		const { results: currentRows } = await env.DB.prepare(
			"SELECT key, value_json, changed_at FROM sync_settings WHERE account_id = ?1",
		)
			.bind(accountId)
			.all<{ key: string; value_json: string; changed_at: number }>();
		const current: Record<string, SettingEntry> = {};
		for (const r of currentRows) {
			current[r.key] = {
				value: JSON.parse(r.value_json),
				changedAt: r.changed_at,
			};
		}
		const held = { live: 0, deleted: 0, places: 0 };
		for (const r of currentRows) {
			if (isThemeSetting(r.key)) {
				if (r.value_json === DELETED_JSON) held.deleted++;
				else held.live++;
			} else if (isRetypePlaceSetting(r.key)) {
				held.places++;
			}
		}
		const incoming: Record<string, SettingEntry> = {};
		for (const [k, raw] of Object.entries(body.settings)) {
			if (!claimsSetting(k)) continue;
			if (
				!raw ||
				typeof raw !== "object" ||
				!Object.hasOwn(raw, "value") ||
				!isPushableSetting(k, raw)
			) {
				return json(400, { error: "invalid_request" });
			}
			const { value, changedAt } = raw as SettingEntry;
			const isNew = !Object.hasOwn(current, k);
			// Past a cap a new theme or typing place is left out, not refused: the rest of the
			// push still lands.
			if (isThemeSetting(k) && isNew) {
				const kind = isDeletedTheme(value) ? "deleted" : "live";
				const cap = kind === "live" ? MAX_LIVE_THEMES : MAX_DELETED_THEMES;
				if (held[kind] >= cap) {
					leftOut.push(k);
					continue;
				}
				held[kind]++;
			} else if (isRetypePlaceSetting(k) && isNew) {
				if (held.places >= MAX_RETYPE_PLACES) {
					leftOut.push(k);
					continue;
				}
				held.places++;
			}
			incoming[k] = { value, changedAt };
		}
		const merged = mergeSettings(current, incoming);
		// A push running beside this one could add keys too: the caps hold in the write itself,
		// counting the keys each cap covers.
		const underCap = (kind: "live" | "deleted") =>
			`(SELECT COUNT(*) FROM sync_settings WHERE account_id = ?1 AND key >= ?6 AND key < ?7
				AND value_json ${kind === "deleted" ? "=" : "<>"} ?8) < ?9`;
		const placesUnderCap =
			"(SELECT COUNT(*) FROM sync_settings WHERE account_id = ?1 AND key >= ?6 AND key < ?7) < ?8";
		for (const [k, entry] of Object.entries(merged)) {
			if (!Object.hasOwn(incoming, k)) continue;
			const isNew = !Object.hasOwn(current, k);
			// A new theme row: the kind of row the cap counts it as.
			const added =
				!isThemeSetting(k) || !isNew
					? undefined
					: isDeletedTheme(entry.value)
						? "deleted"
						: "live";
			const addedPlace = isRetypePlaceSetting(k) && isNew;
			bumpSeq();
			const condition = added
				? ` AND ${underCap(added)}`
				: addedPlace
					? ` AND ${placesUnderCap}`
					: "";
			const statement = env.DB.prepare(
				`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
				 SELECT ?1, ?3, ?4, ?5, ${curSeqSub} WHERE ${sameGen}${condition}
				 ON CONFLICT (account_id, key) DO UPDATE SET
				   value_json = excluded.value_json, changed_at = excluded.changed_at, seq = excluded.seq`,
			);
			const values = [
				accountId,
				state.generation,
				k,
				JSON.stringify(entry.value),
				entry.changedAt,
			];
			if (added || addedPlace) capped.set(statements.length, k);
			statements.push(
				added
					? statement.bind(
							...values,
							THEME_KEY_PREFIX,
							THEME_KEYS_TO,
							DELETED_JSON,
							added === "live" ? MAX_LIVE_THEMES : MAX_DELETED_THEMES,
						)
					: addedPlace
						? statement.bind(
								...values,
								RETYPE_PLACE_KEY_PREFIX,
								RETYPE_KEYS_TO,
								MAX_RETYPE_PLACES,
							)
						: statement.bind(...values),
			);
		}
	}

	// 5. Daily goal changes (insert-once via mergeInsertOnce).
	if (rawGoals.length > 0) {
		const { results: existingRows } = await env.DB.prepare(
			"SELECT id, minutes, effective_date, changed_at FROM sync_daily_goals WHERE account_id = ?1",
		)
			.bind(accountId)
			.all<{
				id: string;
				minutes: number;
				effective_date: string;
				changed_at: number;
			}>();
		const existingIds = new Set(existingRows.map((r) => r.id));
		const merged = mergeInsertOnce(
			existingRows.map((r) => ({
				id: r.id,
				minutes: r.minutes,
				effectiveDate: r.effective_date,
				changedAt: r.changed_at,
			})),
			rawGoals,
		);
		for (const g of merged) {
			if (existingIds.has(g.id)) continue;
			bumpSeq();
			statements.push(
				env.DB.prepare(
					`INSERT OR IGNORE INTO sync_daily_goals (account_id, id, minutes, effective_date, changed_at, seq)
					 SELECT ?1, ?3, ?4, ?5, ?6, ${curSeqSub} WHERE ${sameGen}`,
				).bind(
					accountId,
					state.generation,
					g.id,
					g.minutes,
					g.effectiveDate,
					g.changedAt,
				),
			);
		}
	}

	// 6. Training results (insert-once via mergeInsertOnce).
	if (rawTrain.length > 0) {
		const { results: existingRows } = await env.DB.prepare(
			"SELECT id, kind, completed_at, scores_json FROM sync_training_results WHERE account_id = ?1",
		)
			.bind(accountId)
			.all<{
				id: string;
				kind: string;
				completed_at: number;
				scores_json: string;
			}>();
		const existingIds = new Set(existingRows.map((r) => r.id));
		const merged = mergeInsertOnce(
			existingRows.map((r) => ({
				id: r.id,
				kind: r.kind,
				completedAt: r.completed_at,
				scores: JSON.parse(r.scores_json) as Record<string, number>,
			})),
			rawTrain,
		);
		for (const t of merged) {
			if (existingIds.has(t.id)) continue;
			bumpSeq();
			statements.push(
				env.DB.prepare(
					`INSERT OR IGNORE INTO sync_training_results (account_id, id, kind, completed_at, scores_json, seq)
					 SELECT ?1, ?3, ?4, ?5, ?6, ${curSeqSub} WHERE ${sameGen}`,
				).bind(
					accountId,
					state.generation,
					t.id,
					t.kind,
					t.completedAt,
					JSON.stringify(t.scores),
				),
			);
		}
	}

	if (statements.length > 0) {
		const results = await env.DB.batch(statements);
		// A key the cap stopped inside the write wrote nothing: it is named with the others.
		for (const [index, key] of capped)
			if (results[index]?.meta.changes === 0) leftOut.push(key);
	}

	if (r2ToDelete.length > 0 && env.SYNC_BUCKET) {
		const bucket = env.SYNC_BUCKET;
		ctx.waitUntil(bucket.delete(r2ToDelete).catch(() => {}));
	}

	const after = await ensureSyncAccount(env, accountId);
	return json(
		200,
		// `leftOut`: the setting keys a cap kept out, so the app does not count them as synced.
		{ cursor: `${after.generation}.${after.counter}`, refused, leftOut },
		{ "set-cookie": cookie },
	);
}

/**
 * Deletes the Account's server copy and records Sync as off, in one D1 batch. The
 * generation rotates, so every device runs First sync if Sync is turned back on, and only
 * the old generation's R2 prefix is purged, in `waitUntil`.
 */
async function wipeServerCopy(
	env: AccountEnv,
	ctx: ExecutionContext,
	accountId: string,
	now: number,
): Promise<string> {
	const before = await ensureSyncAccount(env, accountId);
	const newGen = crypto.randomUUID();
	const oldPrefix = generationR2Prefix(accountId, before.generation);
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO sync_accounts (account_id, generation, counter, used_bytes)
			 VALUES (?1, ?2, 0, 0)
			 ON CONFLICT (account_id) DO UPDATE SET generation = excluded.generation, counter = 0, used_bytes = 0`,
		).bind(accountId, newGen),
		env.DB.prepare("DELETE FROM sync_documents WHERE account_id = ?1").bind(
			accountId,
		),
		env.DB.prepare("DELETE FROM sync_tombstones WHERE account_id = ?1").bind(
			accountId,
		),
		env.DB.prepare("DELETE FROM sync_sessions WHERE account_id = ?1").bind(
			accountId,
		),
		env.DB.prepare("DELETE FROM sync_settings WHERE account_id = ?1").bind(
			accountId,
		),
		env.DB.prepare("DELETE FROM sync_daily_goals WHERE account_id = ?1").bind(
			accountId,
		),
		env.DB.prepare(
			"DELETE FROM sync_training_results WHERE account_id = ?1",
		).bind(accountId),
		env.DB.prepare(
			"INSERT OR REPLACE INTO pending_r2_erasures (prefix, created_at) VALUES (?1, ?2)",
		).bind(oldPrefix, now),
		upsertConsent(env, accountId, "off", now),
	]);
	ctx.waitUntil(purgeR2Prefix(env, oldPrefix).catch(() => {}));
	return newGen;
}

/** `POST /api/sync/wipe`: turns Sync off and wipes the server copy. */
async function wipe(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const gate = await gateSync(request, env, true, false);
	if (!gate.ok) return gate.response;
	const { accountId, cookie, now } = gate;
	const generation = await wipeServerCopy(env, ctx, accountId, now);
	return json(200, { ok: true, generation }, { "set-cookie": cookie });
}

type Consent = "on" | "off";

/** The Account's answer to the consent screen, or null before it has answered. */
async function consentOf(
	env: AccountEnv,
	accountId: string,
): Promise<Consent | null> {
	const row = await env.DB.prepare(
		"SELECT consent FROM sync_consent WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ consent: Consent }>();
	return row?.consent ?? null;
}

const consentIsOn = async (env: AccountEnv, accountId: string) =>
	(await consentOf(env, accountId)) === "on";

function upsertConsent(
	env: AccountEnv,
	accountId: string,
	consent: Consent,
	now: number,
) {
	return env.DB.prepare(
		`INSERT INTO sync_consent (account_id, consent, changed_at) VALUES (?1, ?2, ?3)
		 ON CONFLICT (account_id) DO UPDATE SET consent = excluded.consent, changed_at = excluded.changed_at`,
	).bind(accountId, consent, now);
}

/**
 * `GET /api/sync/consent`: whether the Account's plan includes Sync, its answer (`on`, `off`
 * or null) and its ID, so the app learns in one request whether to start Sync or ask. `POST` with
 * `{ consent }` records one; `off` turns Sync off, which deletes any server copy.
 * Needs a session but not Plus: the answer belongs to the Account, whatever its plan.
 */
/** The refusal for a call naming another Account than the session's, or none when required. */
function accountRefusal(
	request: Request,
	accountId: string,
	named: NamedAccount,
): Response | null {
	const expected = request.headers.get("x-sync-account");
	if (expected === null && named === "required")
		return json(400, { error: "account_missing" });
	if (expected !== null && expected !== accountId)
		return json(409, { error: "account_changed" });
	return null;
}

async function consent(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	if (request.method === "POST") {
		const refused = refuseCrossSite(request);
		if (refused) return refused;
	} else if (request.method === "GET") {
		if (request.headers.get("sec-fetch-site") === "cross-site")
			return json(403, { error: "cross_site" });
	} else {
		return json(405, { error: "method_not_allowed" }, { allow: "GET, POST" });
	}
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const accountId = signedIn.account.id;
	const cookie = { "set-cookie": signedIn.cookie };

	// A read on every app open, like /api/plan: it does not spend the Sync requests a pass needs.
	if (request.method === "GET") {
		const now = clock.now();
		const entitlement = await entitlementOf(env, accountId, now);
		const sync = hasFeature(entitlement ? { entitlement } : null, "sync");
		const ended = sync ? null : await plusEnded(env, accountId, now);
		return json(
			200,
			{
				sync,
				consent: await consentOf(env, accountId),
				// Which Account this is, so a shared device keeps one Account's Sync apart
				// from another's (review M3).
				account: accountId,
				// Plus ended: Sync is paused, and the account page says until when the synced
				// copy is kept (ticket 56).
				...(ended ? { plusEnded: ended } : {}),
			},
			cookie,
		);
	}
	// An answer names the Account whose settings it was given on: a tab left on another
	// Account turns nothing on or off for this one.
	const wrongAccount = accountRefusal(request, accountId, "required");
	if (wrongAccount) return wrongAccount;
	const limited = await env.SYNC_LIMITER.limit({ key: `sync:${accountId}` });
	if (!limited.success) return json(429, { error: "rate_limited" });
	const body = (await readJson(request, 1024)) as
		| { consent?: unknown }
		| undefined;
	const answer = body?.consent;
	if (answer !== "on" && answer !== "off")
		return json(400, { error: "invalid_request" });
	const now = clock.now();
	// Every "off" wipes whatever server copy exists, whatever the answer before it, so nothing
	// a write raced in around an earlier withdrawal is left behind (security review M1).
	if (answer === "off" && (await hasServerCopy(env, accountId))) {
		await wipeServerCopy(env, ctx, accountId, now);
	} else {
		await upsertConsent(env, accountId, answer, now).run();
	}
	return json(200, { consent: answer }, cookie);
}

async function hasServerCopy(
	env: AccountEnv,
	accountId: string,
): Promise<boolean> {
	const row = await env.DB.prepare(
		"SELECT 1 FROM sync_accounts WHERE account_id = ?1",
	)
		.bind(accountId)
		.first();
	return row !== null;
}

/** Drops an announce that will not go live. A live row with that ID is left alone. */
async function forgetPending(
	env: AccountEnv,
	accountId: string,
	docId: string,
): Promise<void> {
	await env.DB.prepare(
		"DELETE FROM sync_documents WHERE account_id = ?1 AND id = ?2 AND status = 'pending'",
	)
		.bind(accountId, docId)
		.run();
}

/** Clears announced-but-never-uploaded sync documents older than `cutoffMs` (ticket 51 / 53). */
export async function clearStaleUploads(
	env: AccountEnv,
	cutoffMs: number,
): Promise<number> {
	const res = await env.DB.prepare(
		"DELETE FROM sync_documents WHERE status = 'pending' AND announced_at <= ?1",
	)
		.bind(cutoffMs)
		.run();
	return res.meta.changes ?? 0;
}

/** Live D1 + R2 export source for `GET /api/account/export` (ticket 50 + ticket 53). */
export function d1SyncExportSource(env: AccountEnv): ExportSource {
	return {
		async documents(accountId, cursor, pageLimit) {
			const acc = await env.DB.prepare(
				"SELECT generation FROM sync_accounts WHERE account_id = ?1",
			)
				.bind(accountId)
				.first<{ generation: string }>();
			if (!acc) return [];
			const { results } = await env.DB.prepare(
				`SELECT * FROM sync_documents
				 WHERE account_id = ?1 AND status = 'live' AND (?2 IS NULL OR id > ?2)
				 ORDER BY id ASC LIMIT ?3`,
			)
				.bind(accountId, cursor, pageLimit)
				.all<DocRow>();
			return results.map((r) => ({
				cursor: r.id,
				meta: rowToDoc(r) as unknown as Record<string, unknown>,
				async openBody() {
					if (!env.SYNC_BUCKET) return null;
					const obj = await env.SYNC_BUCKET.get(
						documentR2Key(accountId, acc.generation, r.id),
					);
					return obj?.body ?? null;
				},
			}));
		},
		async sessions(accountId, cursor, pageLimit) {
			const { results } = await env.DB.prepare(
				`SELECT * FROM sync_sessions
				 WHERE account_id = ?1 AND (?2 IS NULL OR id > ?2)
				 ORDER BY id ASC LIMIT ?3`,
			)
				.bind(accountId, cursor, pageLimit)
				.all<SessionRow>();
			return results.map((r) => ({
				cursor: r.id,
				row: { ...rowToSession(r) },
			}));
		},
		async trainingResults(accountId, cursor, pageLimit) {
			const { results } = await env.DB.prepare(
				`SELECT id, kind, completed_at, scores_json FROM sync_training_results
				 WHERE account_id = ?1 AND (?2 IS NULL OR id > ?2)
				 ORDER BY id ASC LIMIT ?3`,
			)
				.bind(accountId, cursor, pageLimit)
				.all<{
					id: string;
					kind: string;
					completed_at: number;
					scores_json: string;
				}>();
			return results.map((r) => ({
				cursor: r.id,
				row: {
					id: r.id,
					kind: r.kind,
					completedAt: r.completed_at,
					scores: JSON.parse(r.scores_json),
				},
			}));
		},
		async dailyGoalChanges(accountId, cursor, pageLimit) {
			const { results } = await env.DB.prepare(
				`SELECT id, minutes, effective_date, changed_at FROM sync_daily_goals
				 WHERE account_id = ?1 AND (?2 IS NULL OR id > ?2)
				 ORDER BY id ASC LIMIT ?3`,
			)
				.bind(accountId, cursor, pageLimit)
				.all<{
					id: string;
					minutes: number;
					effective_date: string;
					changed_at: number;
				}>();
			return results.map((r) => ({
				cursor: r.id,
				row: {
					id: r.id,
					minutes: r.minutes,
					effectiveDate: r.effective_date,
					changedAt: r.changed_at,
				},
			}));
		},
		async settings(accountId, cursor, pageLimit) {
			const { results } = await env.DB.prepare(
				`SELECT key, value_json, changed_at FROM sync_settings
				 WHERE account_id = ?1 AND (?2 IS NULL OR key > ?2)
				 ORDER BY key ASC LIMIT ?3`,
			)
				.bind(accountId, cursor, pageLimit)
				.all<{ key: string; value_json: string; changed_at: number }>();
			return results.map((r) => ({
				cursor: r.key,
				row: {
					key: r.key,
					value: JSON.parse(r.value_json),
					changedAt: r.changed_at,
				},
			}));
		},
	};
}

/** `/api/sync/*`: Sync server routes (ticket 53). */
export async function handleSync(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
	rest: string[],
): Promise<Response> {
	const [action, id] = rest;
	if (action === "pull" && rest.length === 1) {
		return request.method === "GET"
			? pull(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "GET" });
	}
	if (action === "push" && rest.length === 1) {
		return request.method === "POST"
			? push(request, env, ctx)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	}
	if (action === "announce" && rest.length === 1) {
		return request.method === "POST"
			? announce(request, env)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	}
	if (action === "consent" && rest.length === 1) {
		return consent(request, env, ctx);
	}
	if (action === "wipe" && rest.length === 1) {
		return request.method === "POST"
			? wipe(request, env, ctx)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	}
	if (action === "documents" && rest.length === 2 && id) {
		if (request.method === "PUT") return uploadDocument(request, env, id);
		if (request.method === "GET") return downloadDocument(request, env, id);
		return json(405, { error: "method_not_allowed" }, { allow: "GET, PUT" });
	}
	return notFound();
}
