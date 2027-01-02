import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	BACKUP_FORMAT,
	BACKUP_VERSION,
	parseBackup,
	TURNSTILE_ACTION,
} from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import {
	type AccountEnv,
	accountR2Prefix,
	type ExportSource,
	streamSyncExport,
} from "../src/account";
import { clock, requireSession } from "../src/auth";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";

const SITE = "https://speeedy.app";
const POLAR = "https://polar.test/v1";

let mail: { subject?: string; text?: string }[];
let ipCounter = 0;

const fakeEmail = {
	async send(message: { subject?: string; text?: string }) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

function makeFakeBucket(initial: Record<string, string> = {}) {
	const store = new Map(Object.entries(initial));
	let failDelete = false;
	const bucket = {
		store,
		setFailDelete(v: boolean) {
			failDelete = v;
		},
		async list(opts: { prefix?: string; cursor?: string; limit?: number }) {
			const prefix = opts.prefix ?? "";
			const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
			const start = opts.cursor ? Number(opts.cursor) : 0;
			const limit = opts.limit ?? 1000;
			const slice = keys.slice(start, start + limit);
			const next = start + slice.length;
			return {
				objects: slice.map((key) => ({ key })),
				truncated: next < keys.length,
				cursor: next < keys.length ? String(next) : undefined,
			};
		},
		async delete(keys: string | string[]) {
			if (failDelete) throw new Error("r2 unavailable");
			for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
		},
	};
	return bucket;
}

async function call(
	path: string,
	init: RequestInit & {
		cookie?: string;
		bindings?: Record<string, unknown>;
	} = {},
) {
	const { cookie, bindings, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (cookie) headers.set("cookie", cookie);
	if (!headers.has("cf-connecting-ip")) {
		ipCounter += 1;
		headers.set("cf-connecting-ip", `198.51.100.${(ipCounter % 250) + 1}`);
	}
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(`${SITE}${path}`, { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{ ...env, EMAIL: fakeEmail, ...bindings } as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

async function signIn(email: string) {
	await call("/api/auth/code", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
	const res = await call("/api/auth/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, code, surface: "web", adult: true }),
	});
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	return { cookie, accountId: session.account.id };
}

beforeEach(() => {
	mail = [];
	network.use(
		http.post(POSTHOG_CAPTURE_URL, acceptAll),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
	);
});
afterEach(() => vi.restoreAllMocks());

describe("Download my data: GET /api/account/export (ticket 50)", () => {
	it("refuses signed-out requests with 401 and cross-site navigations with 403", async () => {
		const res = await call("/api/account/export");
		expect(res.status).toBe(401);

		const { cookie } = await signIn("xsite@example.com");
		const crossSite = await call("/api/account/export", {
			cookie,
			headers: { "sec-fetch-site": "cross-site" },
		});
		expect(crossSite.status).toBe(403);
	});

	it("rate-limits repeated export requests", async () => {
		const { cookie } = await signIn("rl-export@example.com");
		const limited = await call("/api/account/export", {
			cookie,
			bindings: { AUTH_LIMITER: { limit: async () => ({ success: false }) } },
		});
		expect(limited.status).toBe(429);
	});

	it("returns a SyncExport JSON that parses cleanly through parseBackup", async () => {
		const { cookie, accountId } = await signIn("export@example.com");
		const res = await call("/api/account/export", { cookie });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-disposition")).toContain(
			'filename="speeedy-data.json"',
		);
		expect(res.headers.get("cache-control")).toBe("no-store");

		const text = await res.text();
		const parsed = parseBackup(text);
		expect(parsed.ok).toBe(true);
		const raw = JSON.parse(text) as {
			format: string;
			version: number;
			account: {
				id: string;
				email: string;
				signIns: unknown[];
				syncConsent: unknown;
			};
		};
		expect(raw.format).toBe(BACKUP_FORMAT);
		expect(raw.version).toBe(BACKUP_VERSION);
		expect(raw.account.id).toBe(accountId);
		expect(raw.account.email).toBe("export@example.com");
		expect(raw.account.signIns).toHaveLength(1);
		expect(raw.account.syncConsent).toBeNull();
	});

	it("includes the Account's answer to the Sync consent screen and when it was given", async () => {
		const { cookie, accountId } = await signIn("consent-export@example.com");
		vi.spyOn(clock, "now").mockReturnValue(1_765_000_000_000);
		const answered = await call("/api/sync/consent", {
			method: "POST",
			cookie,
			headers: {
				"content-type": "application/json",
				"x-sync-account": accountId,
			},
			body: JSON.stringify({ consent: "on" }),
		});
		expect(answered.status).toBe(200);
		const res = await call("/api/account/export", { cookie });
		const raw = JSON.parse(await res.text()) as {
			account: { syncConsent: unknown };
		};
		expect(raw.account.syncConsent).toEqual({
			consent: "on",
			changedAt: 1_765_000_000_000,
		});
	});

	it("includes the Server Voice places the Account holds (ticket 121)", async () => {
		const { cookie, accountId } = await signIn("places-export@example.com");
		await env.DB.prepare(
			"INSERT INTO voice_places (id, account_id, expires_at) VALUES ('exported-place', ?1, 1765000030000)",
		)
			.bind(accountId)
			.run();
		const res = await call("/api/account/export", { cookie });
		const raw = JSON.parse(await res.text()) as {
			account: { voicePlaces: unknown };
		};
		expect(raw.account.voicePlaces).toEqual([{ expiresAt: 1_765_000_030_000 }]);
	});

	it("includes the Account's timed-out Server Voice requests (security M1)", async () => {
		const { cookie, accountId } = await signIn("timeouts-export@example.com");
		await env.DB.prepare(
			"INSERT INTO voice_timeouts (account_id, window_start, seconds) VALUES (?1, 1765000000000, 42)",
		)
			.bind(accountId)
			.run();
		const res = await call("/api/account/export", { cookie });
		const raw = JSON.parse(await res.text()) as {
			account: { voiceTimeouts: unknown };
		};
		expect(raw.account.voiceTimeouts).toEqual({
			since: 1_765_000_000_000,
			seconds: 42,
		});
	});

	it("streams D1 rows page by page and pipes raw R2 document bytes directly", async () => {
		const docJson = JSON.stringify({
			version: 1,
			blocks: [
				{ kind: "paragraph", text: "Hello streaming world.", spans: [] },
			],
		});
		const docBytes = new TextEncoder().encode(docJson);
		const hash = "a".repeat(64);
		const pagesRead: (string | null)[] = [];

		// 65 sessions forces 2 pages (PAGE_SIZE = 50).
		const allSessions = Array.from({ length: 65 }, (_, i) => ({
			cursor: String(i),
			row: {
				id: `sess_${i}`,
				documentId: null,
				date: "2026-12-09",
				startedAt: 1_700_000_000_000 + i * 1000,
				activeMs: 60_000,
				wordsRead: 250,
				wpm: 250,
			},
		}));

		const source: ExportSource = {
			async documents(_accountId, cursor) {
				if (cursor !== null) return [];
				return [
					{
						cursor: "doc_1",
						meta: {
							id: "doc_1",
							title: "Sample",
							titleChangedAt: 1_700_000_000_000,
							language: "en",
							languageOverride: null,
							languageOverrideChangedAt: 0,
							contentHash: hash,
							position: { block: 0, offset: 0 },
							progress: 0,
							positionChangedAt: 1_700_000_000_000,
						},
						async openBody() {
							// Split into two chunks to prove streaming chunk-by-chunk piping.
							return new ReadableStream<Uint8Array>({
								start(ctrl) {
									ctrl.enqueue(docBytes.slice(0, 16));
									ctrl.enqueue(docBytes.slice(16));
									ctrl.close();
								},
							});
						},
					},
				];
			},
			async sessions(_accountId, cursor, limit) {
				pagesRead.push(cursor);
				const start = cursor === null ? 0 : Number(cursor) + 1;
				return allSessions.slice(start, start + limit);
			},
			async trainingResults() {
				return [];
			},
			async dailyGoalChanges() {
				return [];
			},
			async settings() {
				return [
					{
						cursor: "wpm",
						row: { key: "wpm", value: 350, changedAt: 1_700_000_000_000 },
					},
				];
			},
		};

		const stream = streamSyncExport(
			env as AccountEnv,
			"acc_stream",
			{ id: "acc_stream", email: "stream@example.com" },
			source,
			1_700_000_000_000,
		);
		const text = await new Response(stream).text();
		expect(pagesRead).toEqual([null, "49"]);

		const parsed = parseBackup(text);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.backup.documents).toHaveLength(1);
			const block = parsed.backup.documents[0]?.document.blocks[0];
			expect(block?.kind === "paragraph" ? block.text : "").toBe(
				"Hello streaming world.",
			);
			expect(parsed.backup.sessions).toHaveLength(65);
			expect(parsed.backup.settings).toHaveLength(1);
		}
	});
});

describe("Account deletion: POST /api/account/delete (ticket 50)", () => {
	it("requires sign-in, same-site origin, and explicit confirmation", async () => {
		expect(
			(
				await call("/api/account/delete", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ confirm: true }),
				})
			).status,
		).toBe(401);

		const { cookie } = await signIn("confirm@example.com");
		expect(
			(
				await call("/api/account/delete", {
					method: "POST",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({}),
				})
			).status,
		).toBe(400);
	});

	it("erases provider Customer, removes every D1 row at once, signs other devices out, and purges R2 in waitUntil", async () => {
		const device1 = await signIn("delete-me@example.com");
		const device2 = await signIn("delete-me@example.com");
		const { accountId } = device1;

		// Seed billing rows and R2 objects for this Account.
		await env.DB.batch([
			env.DB.prepare(
				"INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES (?1, 'polar', ?2)",
			).bind(accountId, clock.now()),
			env.DB.prepare(
				`INSERT INTO billing_entitlements (account_id, plan, status, provider, as_of)
				 VALUES (?1, 'plus', 'active', 'polar', ?2)`,
			).bind(accountId, clock.now()),
			// A synced Custom Theme (ticket 98).
			env.DB.prepare(
				`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
				 VALUES (?1, 'customTheme:t1', '{"deleted":true}', ?2, 1)`,
			).bind(accountId, clock.now()),
			// Voice Hours used, and a Server Voice place still held (ticket 121).
			env.DB.prepare(
				"INSERT INTO voice_usage (account_id, period_key, used_seconds) VALUES (?1, 'cal:2026-12', 5)",
			).bind(accountId),
			env.DB.prepare(
				"INSERT INTO voice_places (id, account_id, expires_at) VALUES ('deleted-place', ?1, ?2)",
			).bind(accountId, clock.now() + 30_000),
		]);

		const erasedAtPolar: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				erasedAtPolar.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);

		const bucket = makeFakeBucket({
			[`${accountR2Prefix(accountId)}doc_1.json`]: '{"text":"secret"}',
			[`${accountR2Prefix(accountId)}doc_2.json`]: '{"text":"more"}',
			"sync/other_account/doc_1.json": '{"text":"keep"}',
		});

		const res = await call("/api/account/delete", {
			method: "POST",
			cookie: device1.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
			bindings: { SYNC_BUCKET: bucket },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
		expect(erasedAtPolar).toEqual([accountId]);

		// Every D1 row for the Account is gone.
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM billing_entitlements WHERE account_id = ?1",
			)
				.bind(accountId)
				.first(),
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_settings WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
		for (const table of ["voice_usage", "voice_places"]) {
			expect(
				await env.DB.prepare(`SELECT 1 FROM ${table} WHERE account_id = ?1`)
					.bind(accountId)
					.first(),
			).toBeNull();
		}

		// Other device is signed out on next contact.
		expect(
			(await call("/api/auth/sign-ins", { cookie: device2.cookie })).status,
		).toBe(401);

		// R2 prefix was purged in waitUntil, other Account's objects stayed, pending row cleared.
		expect([...bucket.store.keys()]).toEqual(["sync/other_account/doc_1.json"]);
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM pending_r2_erasures WHERE prefix = ?1",
			)
				.bind(accountR2Prefix(accountId))
				.first(),
		).toBeNull();
	});

	it("keeps pending_r2_erasures row for the daily cron when R2 purge fails in waitUntil", async () => {
		const { cookie, accountId } = await signIn("r2-fail@example.com");
		const bucket = makeFakeBucket({
			[`${accountR2Prefix(accountId)}doc_1.json`]: "{}",
		});
		bucket.setFailDelete(true);

		const res = await call("/api/account/delete", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
			bindings: { SYNC_BUCKET: bucket },
		});
		expect(res.status).toBe(200);
		// D1 Account is deleted, and pending_r2_erasures stays for ticket 51's daily cron.
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
		expect(
			await env.DB.prepare(
				"SELECT 1 FROM pending_r2_erasures WHERE prefix = ?1",
			)
				.bind(accountR2Prefix(accountId))
				.first(),
		).not.toBeNull();
	});

	it("exports and deletes a free Account completely, AI rows included, without touching other Accounts (ticket 158)", async () => {
		const free1 = await signIn("free-ai@example.com");
		const free2 = await signIn("free-ai@example.com");
		const other = await signIn("other-free@example.com");
		const now = clock.now();

		await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO ai_actions (id, account_id, kind, period_key, state, created_at, lease_until)
				 VALUES ('ai_free_1', ?1, 'quiz', 'cal:2026-12', 'used', ?2, ?3),
				        ('ai_free_2', ?1, 'quiz', 'cal:2026-12', 'refunded', ?4, ?3),
				        ('ai_other_1', ?5, 'quiz', 'cal:2026-12', 'used', ?2, ?3)`,
			).bind(free1.accountId, now, now + 60_000, now + 1, other.accountId),
			env.DB.prepare(
				`INSERT INTO auth_email_reverts (id, account_id, old_email, created_at, expires_at)
				 VALUES ('rev_free', ?1, 'old-free@example.com', ?2, ?3)`,
			).bind(free1.accountId, now, now + 60_000),
		]);

		// Download my data works for a free Account and includes only its own AI rows.
		const exported = await call("/api/account/export", {
			cookie: free1.cookie,
		});
		expect(exported.status).toBe(200);
		const text = await exported.text();
		expect(parseBackup(text).ok).toBe(true);
		const raw = JSON.parse(text) as {
			account: {
				id: string;
				email: string;
				entitlement: unknown;
				aiActions: unknown[];
				signIns: unknown[];
			};
		};
		expect(raw.account.id).toBe(free1.accountId);
		expect(raw.account.email).toBe("free-ai@example.com");
		expect(raw.account.entitlement).toBeNull();
		expect(raw.account.signIns).toHaveLength(2);
		expect(raw.account.aiActions).toEqual([
			{ kind: "quiz", state: "used", periodKey: "cal:2026-12", at: now },
			{
				kind: "quiz",
				state: "refunded",
				periodKey: "cal:2026-12",
				at: now + 1,
			},
		]);

		// Deleting a free Account needs no billing provider call and removes every row it owns.
		const polarCalls: string[] = [];
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, ({ params }) => {
				polarCalls.push(String(params.id));
				return new HttpResponse(null, { status: 204 });
			}),
		);
		const deleted = await call("/api/account/delete", {
			method: "POST",
			cookie: free1.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
		});
		expect(deleted.status).toBe(200);
		expect(deleted.headers.get("set-cookie")).toContain("Max-Age=0");
		expect(polarCalls).toEqual([]);

		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(free1.accountId)
				.first(),
		).toBeNull();
		for (const table of ["auth_sessions", "ai_actions", "auth_email_reverts"]) {
			expect(
				await env.DB.prepare(`SELECT 1 FROM ${table} WHERE account_id = ?1`)
					.bind(free1.accountId)
					.first(),
				table,
			).toBeNull();
		}
		expect(
			(await call("/api/auth/sign-ins", { cookie: free2.cookie })).status,
		).toBe(401);

		// Another free Account and its AI rows are untouched.
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(other.accountId)
				.first(),
		).not.toBeNull();
		expect(
			await env.DB.prepare("SELECT 1 FROM ai_actions WHERE account_id = ?1")
				.bind(other.accountId)
				.first(),
		).not.toBeNull();
	});

	it("fails closed with 502 and keeps the Account when provider eraseCustomer fails", async () => {
		const { cookie, accountId } = await signIn("polar-down@example.com");
		await env.DB.prepare(
			"INSERT INTO billing_customers (account_id, provider, checkout_at) VALUES (?1, 'polar', ?2)",
		)
			.bind(accountId, clock.now())
			.run();
		network.use(
			http.delete(`${POLAR}/customers/external/:id`, () =>
				HttpResponse.json({ detail: "down" }, { status: 503 }),
			),
		);
		const res = await call("/api/account/delete", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
		});
		expect(res.status).toBe(502);
		expect(
			await env.DB.prepare("SELECT 1 FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.first(),
		).not.toBeNull();
	});
});
