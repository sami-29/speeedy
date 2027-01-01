import { BACKUP_FORMAT, BACKUP_VERSION } from "@speeedy/contracts";
import { CLEARED_COOKIE, clock, requireSession } from "./auth";
import { eraseAccountProviders } from "./billing";
import { ProviderError } from "./billing/provider";
import { readJson } from "./body";
import { json, notFound } from "./respond";
import { refuseCrossSite } from "./same-site";

const MAX_BODY_BYTES = 1024;
const PAGE_SIZE = 50;
const encoder = new TextEncoder();

export type AccountEnv = Env & {
	/** Bound once Sync (ticket 53) adds the R2 bucket for synced document text. */
	SYNC_BUCKET?: R2Bucket;
};

/** One document row to stream into the export, with its raw JSON text stream from R2. */
export interface ExportDocumentRow {
	/** Keyset cursor for pagination. */
	cursor: string;
	/** Every field of `BackupDocument` except `document` (which is piped as raw bytes). */
	meta: Record<string, unknown>;
	/** Raw UTF-8 JSON bytes of the `Document` object (piped directly from R2). */
	openBody: () => Promise<ReadableStream<Uint8Array> | null>;
}

/**
 * Paginated data source for streaming `GET /api/account/export`. Each method returns up to
 * `limit` rows strictly after `cursor` (or from the start when `cursor` is null), so the
 * export never holds all rows in memory at once.
 */
export interface ExportSource {
	documents(
		accountId: string,
		cursor: string | null,
		limit: number,
	): Promise<ExportDocumentRow[]>;
	sessions(
		accountId: string,
		cursor: string | null,
		limit: number,
	): Promise<{ cursor: string; row: Record<string, unknown> }[]>;
	trainingResults(
		accountId: string,
		cursor: string | null,
		limit: number,
	): Promise<{ cursor: string; row: Record<string, unknown> }[]>;
	dailyGoalChanges(
		accountId: string,
		cursor: string | null,
		limit: number,
	): Promise<{ cursor: string; row: Record<string, unknown> }[]>;
	settings(
		accountId: string,
		cursor: string | null,
		limit: number,
	): Promise<{ cursor: string; row: Record<string, unknown> }[]>;
}

/** Default source before Sync (ticket 53) creates the `sync_*` tables. */
const EMPTY_SYNC_SOURCE: ExportSource = {
	documents: async () => [],
	sessions: async () => [],
	trainingResults: async () => [],
	dailyGoalChanges: async () => [],
	settings: async () => [],
};

/** R2 key prefix holding all synced document objects for an Account. */
export const accountR2Prefix = (accountId: string) => `sync/${accountId}/`;

/**
 * Deletes every R2 object under `prefix` in pages, then removes its `pending_r2_erasures` row.
 * Safe to retry from the daily cron (ticket 51) if `waitUntil` is cut short.
 */
export async function purgeR2Prefix(
	env: AccountEnv,
	prefix: string,
): Promise<void> {
	const bucket = env.SYNC_BUCKET;
	if (!bucket) throw new Error("Sync bucket unavailable");
	let cursor: string | undefined;
	for (;;) {
		const listed = await bucket.list({ prefix, cursor, limit: 1000 });
		if (listed.objects.length > 0) {
			await bucket.delete(listed.objects.map((obj) => obj.key));
		}
		if (!listed.truncated) break;
		cursor = listed.cursor;
	}
	await env.DB.prepare("DELETE FROM pending_r2_erasures WHERE prefix = ?1")
		.bind(prefix)
		.run();
}

/**
 * Deletes an Account and every server-side row owned by it (ticket 50):
 * 1. Erases the Customer at each billing provider (failing closed on provider error so a paid
 *    subscription is never orphaned).
 * 2. Atomically records the R2 prefix in `pending_r2_erasures` and deletes `auth_accounts`
 *    (cascading to sessions, reverts, billing rows and alerts; other devices are signed out
 *    on next contact).
 * 3. Purges the R2 prefix in `ctx.waitUntil` after D1 commits.
 */
export async function deleteAccountNow(
	env: AccountEnv,
	ctx: ExecutionContext,
	accountId: string,
	now = clock.now(),
): Promise<void> {
	await eraseAccountProviders(env, accountId);
	const prefix = accountR2Prefix(accountId);
	await env.DB.batch([
		env.DB.prepare(
			`INSERT OR REPLACE INTO pending_r2_erasures (prefix, created_at)
			 VALUES (?1, ?2)`,
		).bind(prefix, now),
		env.DB.prepare("DELETE FROM auth_accounts WHERE id = ?1").bind(accountId),
	]);
	ctx.waitUntil(purgeR2Prefix(env, prefix).catch(() => {}));
}

async function readAccountSection(
	env: Env,
	accountId: string,
): Promise<Record<string, unknown> | null> {
	const account = await env.DB.prepare(
		"SELECT id, email, created_at, adult_at, extra_voice_hours FROM auth_accounts WHERE id = ?1",
	)
		.bind(accountId)
		.first<{
			id: string;
			email: string;
			created_at: number;
			adult_at: number | null;
			extra_voice_hours: number;
		}>();
	if (!account) return null;
	const { results: signIns } = await env.DB.prepare(
		"SELECT id, surface, last_used_at FROM auth_sessions WHERE account_id = ?1 ORDER BY last_used_at DESC",
	)
		.bind(accountId)
		.all<{ id: string; surface: string; last_used_at: number }>();
	const entitlement = await env.DB.prepare(
		`SELECT plan, status, period_end, cancel_at_period_end, provider
		 FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.first<{
			plan: string;
			status: string;
			period_end: number | null;
			cancel_at_period_end: number;
			provider: string;
		}>();
	const { results: aiActions } = await env.DB.prepare(
		"SELECT kind, state, period_key, created_at FROM ai_actions WHERE account_id = ?1 ORDER BY created_at, id",
	)
		.bind(accountId)
		.all<{
			kind: string;
			state: string;
			period_key: string;
			created_at: number;
		}>();
	const { results: aiPermissions } = await env.DB.prepare(
		"SELECT kind, state, notice_version, changed_at FROM ai_permissions WHERE account_id = ?1 ORDER BY kind",
	)
		.bind(accountId)
		.all<{
			kind: string;
			state: string;
			notice_version: string;
			changed_at: number;
		}>();
	const syncConsent = await env.DB.prepare(
		"SELECT consent, changed_at FROM sync_consent WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ consent: string; changed_at: number }>();
	// Places held by Server Voice requests still running (ticket 121): at most a few, each
	// gone within 30 s.
	const { results: voicePlaces } = await env.DB.prepare(
		"SELECT expires_at FROM voice_places WHERE account_id = ?1 ORDER BY expires_at",
	)
		.bind(accountId)
		.all<{ expires_at: number }>();
	// Seconds its timed-out requests kept of the global budget, counted from `since` (security M1).
	const voiceTimeouts = await env.DB.prepare(
		"SELECT window_start, seconds FROM voice_timeouts WHERE account_id = ?1",
	)
		.bind(accountId)
		.first<{ window_start: number; seconds: number }>();
	return {
		id: account.id,
		email: account.email,
		createdAt: account.created_at,
		adultAt: account.adult_at,
		extraVoiceHours: account.extra_voice_hours,
		signIns: signIns.map((s) => ({
			id: s.id,
			surface: s.surface,
			lastUsedAt: s.last_used_at,
		})),
		entitlement: entitlement
			? {
					plan: entitlement.plan,
					status: entitlement.status,
					periodEnd: entitlement.period_end,
					cancelAtPeriodEnd: entitlement.cancel_at_period_end === 1,
					provider: entitlement.provider,
				}
			: null,
		syncConsent: syncConsent
			? { consent: syncConsent.consent, changedAt: syncConsent.changed_at }
			: null,
		// AI actions asked for (ticket 116): what, how each ended, when. No text is ever kept.
		aiActions: aiActions.map((row) => ({
			kind: row.kind,
			state: row.state,
			periodKey: row.period_key,
			at: row.created_at,
		})),
		// Per-feature AI permission choices (ticket 160): state, notice version, time; no text.
		aiPermissions: aiPermissions.map((row) => ({
			kind: row.kind,
			state: row.state,
			noticeVersion: row.notice_version,
			changedAt: row.changed_at,
		})),
		voicePlaces: voicePlaces.map((p) => ({ expiresAt: p.expires_at })),
		voiceTimeouts: voiceTimeouts
			? { since: voiceTimeouts.window_start, seconds: voiceTimeouts.seconds }
			: null,
	};
}

/**
 * Streams a `SyncExport` (`BackupFile` + `account`) with backpressure: D1 rows are read
 * page-by-page and document text objects are piped as raw bytes through a `TransformStream`
 * so a slow reader pauses upstream D1/R2 reads instead of buffering past the 128 MB limit.
 */
export function streamSyncExport(
	_env: AccountEnv,
	accountId: string,
	accountSection: Record<string, unknown>,
	source: ExportSource = EMPTY_SYNC_SOURCE,
	now = clock.now(),
): ReadableStream<Uint8Array> {
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const writer = writable.getWriter();
	const write = (text: string) => writer.write(encoder.encode(text));

	async function writePagedList(
		name: string,
		fetchPage: (
			cursor: string | null,
			limit: number,
		) => Promise<{ cursor: string; row: Record<string, unknown> }[]>,
	) {
		await write(`,"${name}":[`);
		let cursor: string | null = null;
		let first = true;
		for (;;) {
			const page = await fetchPage(cursor, PAGE_SIZE);
			if (page.length === 0) break;
			for (const entry of page) {
				if (!first) await write(",");
				first = false;
				await write(JSON.stringify(entry.row));
				cursor = entry.cursor;
			}
			if (page.length < PAGE_SIZE) break;
		}
		await write("]");
	}

	void (async () => {
		try {
			await write(
				`{"format":${JSON.stringify(BACKUP_FORMAT)},"version":${BACKUP_VERSION},"exportedAt":${now},"account":${JSON.stringify(accountSection)},"documents":[`,
			);
			let docCursor: string | null = null;
			let firstDoc = true;
			for (;;) {
				const page = await source.documents(accountId, docCursor, PAGE_SIZE);
				if (page.length === 0) break;
				for (const doc of page) {
					docCursor = doc.cursor;
					const body = await doc.openBody();
					if (!body) continue;
					if (!firstDoc) await write(",");
					firstDoc = false;
					const metaJson = JSON.stringify(doc.meta);
					await write(
						metaJson === "{}"
							? '{"document":'
							: `${metaJson.slice(0, -1)},"document":`,
					);
					const reader = body.getReader();
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						if (value && value.byteLength > 0) await writer.write(value);
					}
					await write("}");
				}
				if (page.length < PAGE_SIZE) break;
			}
			await write("]");

			await writePagedList("sessions", (c, n) =>
				source.sessions(accountId, c, n),
			);
			await writePagedList("trainingResults", (c, n) =>
				source.trainingResults(accountId, c, n),
			);
			await writePagedList("dailyGoalChanges", (c, n) =>
				source.dailyGoalChanges(accountId, c, n),
			);
			await writePagedList("settings", (c, n) =>
				source.settings(accountId, c, n),
			);
			await write("}");
			await writer.close();
		} catch (error) {
			await writer.abort(error).catch(() => {});
		}
	})();

	return readable;
}

async function exportAccount(
	request: Request,
	env: AccountEnv,
	source: ExportSource,
): Promise<Response> {
	if (request.headers.get("sec-fetch-site") === "cross-site")
		return json(403, { error: "cross_site" });
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	const [byAccount, byIp] = await Promise.all([
		env.AUTH_LIMITER.limit({ key: `export:account:${signedIn.account.id}` }),
		env.AUTH_LIMITER.limit({ key: `export:ip:${ip}` }),
	]);
	if (!byAccount.success || !byIp.success)
		return json(429, { error: "rate_limited" });
	const accountSection = await readAccountSection(env, signedIn.account.id);
	if (!accountSection) return json(401, { error: "signed_out" });
	const stream = streamSyncExport(
		env,
		signedIn.account.id,
		accountSection,
		source,
	);
	return new Response(stream, {
		status: 200,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"content-disposition": 'attachment; filename="speeedy-data.json"',
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"set-cookie": signedIn.cookie,
		},
	});
}

async function removeAccount(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	const limited = await env.AUTH_LIMITER.limit({ key: `delete:${ip}` });
	if (!limited.success) return json(429, { error: "rate_limited" });
	const body = (await readJson(request, MAX_BODY_BYTES)) as
		| { confirm?: unknown }
		| undefined;
	if (body?.confirm !== true)
		return json(400, { error: "confirmation_required" });
	try {
		await deleteAccountNow(env, ctx, signedIn.account.id);
	} catch (error) {
		if (error instanceof ProviderError)
			return json(502, { error: "provider_failed" });
		throw error;
	}
	return json(200, { ok: true }, { "set-cookie": CLEARED_COOKIE });
}

/** `/api/account/<action>`: Download my data and Account deletion (ticket 50). */
export async function handleAccount(
	request: Request,
	env: AccountEnv,
	ctx: ExecutionContext,
	action: string | undefined,
	source: ExportSource = EMPTY_SYNC_SOURCE,
): Promise<Response> {
	if (action === "export") {
		return request.method === "GET"
			? exportAccount(request, env, source)
			: json(405, { error: "method_not_allowed" }, { allow: "GET" });
	}
	if (action === "delete") {
		return request.method === "POST"
			? removeAccount(request, env, ctx)
			: json(405, { error: "method_not_allowed" }, { allow: "POST" });
	}
	return notFound();
}
