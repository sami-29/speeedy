import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	type Document,
	hashDocument,
	parseBackup,
	TURNSTILE_ACTION,
} from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { clearStaleUploads, SYNC_PROTOCOL_CURRENT } from "../src/sync";
import { network } from "./network";

const SITE = "https://speeedy.app";
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const PERIOD_END = Date.UTC(2027, 0, 10, 12, 0, 0);

let mail: { subject?: string; text?: string }[];
let ipCounter = 0;
/** The Account each signed-in cookie is for, so a Sync call names it as the app does. */
const accountOf = new Map<string, string>();

const fakeEmail = {
	async send(message: { subject?: string; text?: string }) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

async function call(
	path: string,
	init: RequestInit & {
		cookie?: string;
		protocol?: number | null;
		/** `x-sync-account`: the cookie's own Account unless named; null sends none. */
		account?: string | null;
		bindings?: Record<string, unknown>;
	} = {},
) {
	const {
		cookie,
		protocol = SYNC_PROTOCOL_CURRENT,
		account,
		bindings,
		...rest
	} = init;
	const headers = new Headers(rest.headers);
	const named =
		account === undefined && cookie ? accountOf.get(cookie) : account;
	if (named && path.startsWith("/api/sync/") && !headers.has("x-sync-account"))
		headers.set("x-sync-account", named);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (protocol !== null && !headers.has("x-sync-protocol")) {
		headers.set("x-sync-protocol", String(protocol));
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
		{ ...env, EMAIL: fakeEmail, ...bindings } as unknown as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

async function signIn(email: string, withPlus = true) {
	await call("/api/auth/code", {
		method: "POST",
		protocol: null,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
	const res = await call("/api/auth/verify", {
		method: "POST",
		protocol: null,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, code, surface: "web", adult: true }),
	});
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	accountOf.set(cookie, session.account.id);
	if (withPlus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(session.account.id, PERIOD_END, NOW)
			.run();
	}
	// These tests are about the routes once Sync is on; sync-consent.test.ts covers the answer.
	await env.DB.prepare(
		"INSERT INTO sync_consent (account_id, consent, changed_at) VALUES (?1, 'on', ?2)",
	)
		.bind(session.account.id, NOW)
		.run();
	return { cookie, accountId: session.account.id };
}

function sampleDoc(text: string): Document {
	return {
		version: 1,
		blocks: [{ kind: "paragraph", text, spans: [] }],
	};
}

beforeEach(async () => {
	mail = [];
	accountOf.clear();
	vi.spyOn(clock, "now").mockReturnValue(NOW);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_accounts"),
		env.DB.prepare("DELETE FROM pending_r2_erasures"),
	]);
	network.use(
		http.post("https://posthog.test/batch/", () =>
			HttpResponse.json({ status: 1 }),
		),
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

describe("Sync server: /api/sync/* (ticket 53)", () => {
	it("enforces protocol version (accepts only 3, refuses older), session, and Plus", async () => {
		const free = await signIn("free-sync@example.com", false);
		// 1 and 2 merge without owners: an app that old must update first (Gate H1).
		for (const protocol of [0, 1, 2]) {
			const refused = await call("/api/sync/pull", {
				cookie: free.cookie,
				protocol,
			});
			expect(refused.status).toBe(426);
			expect(await refused.json()).toMatchObject({
				error: "protocol_unsupported",
				current: 3,
				supported: [3],
			});
		}
		expect(
			(await call("/api/sync/pull", { cookie: free.cookie, protocol: 3 }))
				.status,
		).toBe(403);
		expect((await call("/api/sync/pull", { protocol: 3 })).status).toBe(401);
	});

	it("names the session's Account on every pull, as the consent read does (issue 112, R2)", async () => {
		const a = await signIn("reader-a@example.com");
		const b = await signIn("reader-b@example.com");
		for (const reader of [a, b]) {
			const pulled = await call("/api/sync/pull", { cookie: reader.cookie });
			expect(pulled.status).toBe(200);
			expect(await pulled.json()).toMatchObject({ account: reader.accountId });
			const consent = await call("/api/sync/consent", {
				cookie: reader.cookie,
			});
			expect(await consent.json()).toMatchObject({ account: reader.accountId });
		}
		expect(a.accountId).not.toBe(b.accountId);
	});

	it("refuses a call for another Account than the session's before it reads or writes (Gate M1)", async () => {
		const a = await signIn("pass-a@example.com");
		const b = await signIn("pass-b@example.com");
		const doc = sampleDoc("A's text, pushed after B signed in.");
		const document = {
			id: "doc_a",
			contentHash: await hashDocument(doc),
			language: "en",
			title: "A's",
			titleChangedAt: NOW,
			languageOverride: null,
			languageOverrideChangedAt: 0,
			position: { block: 0, offset: 0 },
			progress: 0,
			positionChangedAt: NOW,
		};
		const json = { "content-type": "application/json" };
		// A's pass pulled as A; the cookie is now B's.
		const asA = { cookie: b.cookie, account: a.accountId, headers: json };
		const calls = [
			() =>
				call("/api/sync/announce", {
					...asA,
					method: "POST",
					body: JSON.stringify({ document, byteSize: 64 }),
				}),
			() =>
				call("/api/sync/documents/doc_a", {
					...asA,
					method: "PUT",
					body: JSON.stringify(doc),
				}),
			() =>
				call("/api/sync/push", {
					...asA,
					method: "POST",
					body: JSON.stringify({
						documents: [document],
						sessions: [
							{
								id: "s_a",
								documentId: null,
								date: "2026-12-10",
								startedAt: NOW,
								activeMs: 1_000,
								wordsRead: 10,
								wpm: 600,
							},
						],
					}),
				}),
			() => call("/api/sync/pull", asA),
			() => call("/api/sync/documents/doc_a", asA),
		];
		for (const send of calls) {
			const refused = await send();
			expect(refused.status).toBe(409);
			expect(await refused.json()).toEqual({ error: "account_changed" });
		}
		// Nothing reached B's account.
		const pulled = (await (
			await call("/api/sync/pull", { cookie: b.cookie })
		).json()) as { documents: unknown[]; sessions: unknown[] };
		expect(pulled.documents).toEqual([]);
		expect(pulled.sessions).toEqual([]);
		const rows = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sync_documents WHERE account_id = ?1",
		)
			.bind(b.accountId)
			.first<{ n: number }>();
		expect(rows?.n).toBe(0);
	});

	it("keeps the language a document delete wrote over a copy from before it, in either order (ticket 114)", async () => {
		const json = { "content-type": "application/json" };
		const copy = (over: Record<string, unknown>) => ({
			id: "s_lang",
			documentId: null,
			date: "2026-12-10",
			startedAt: NOW,
			wordsRead: 10,
			wpm: 600,
			...over,
		});
		// German sorts before French, so keeping the later code would bring French back.
		const rewritten = copy({
			activeMs: 1_000,
			language: "de",
			languageChangedAt: NOW,
		});
		const before = copy({ activeMs: 5_000, language: "fr" });
		for (const [index, order] of [
			[rewritten, before],
			[before, rewritten],
		].entries()) {
			const { cookie } = await signIn(`language-${index}@example.com`);
			for (const session of order) {
				const res = await call("/api/sync/push", {
					cookie,
					method: "POST",
					headers: json,
					body: JSON.stringify({ sessions: [session] }),
				});
				expect(res.status).toBe(200);
			}
			const pulled = (await (
				await call("/api/sync/pull", { cookie })
			).json()) as { sessions: unknown[] };
			expect(pulled.sessions).toEqual([
				{ ...before, language: "de", languageChangedAt: NOW },
			]);
		}
	});

	it("keeps the reading settings that sync, each only with a value of its kind (ticket 55)", async () => {
		const json = { "content-type": "application/json" };
		const { cookie } = await signIn("settings@example.com");
		const push = (settings: Record<string, unknown>) =>
			call("/api/sync/push", {
				cookie,
				method: "POST",
				headers: json,
				body: JSON.stringify({ settings }),
			});
		expect(
			(await push({ wpm: { value: "fast", changedAt: NOW } })).status,
		).toBe(400);
		expect(
			(
				await push({
					wpm: { value: 420, changedAt: NOW },
					bionic: { value: true, changedAt: NOW },
					theme: { value: "dark", changedAt: NOW },
				})
			).status,
		).toBe(200);
		const pulled = (await (
			await call("/api/sync/pull", { cookie })
		).json()) as {
			settings: Record<string, unknown>;
		};
		expect(pulled.settings).toEqual({
			wpm: { value: 420, changedAt: NOW },
			bionic: { value: true, changedAt: NOW },
		});
	});

	it("refuses a call that changes the account without naming the Account it is for", async () => {
		const { cookie } = await signIn("unnamed@example.com");
		const unnamed = { cookie, account: null, method: "POST" };
		const pushed = await call("/api/sync/push", {
			...unnamed,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(pushed.status).toBe(400);
		expect(await pushed.json()).toEqual({ error: "account_missing" });
		// A read names it or not: the pull tells the app whose the session is.
		expect(
			(await call("/api/sync/pull", { cookie, account: null })).status,
		).toBe(200);
	});

	it("runs announce -> upload (with shared hashDocument check) -> pull -> download -> export", async () => {
		const { cookie } = await signIn("sync-reader@example.com");
		const doc = sampleDoc("Hello synced world.");
		const contentHash = await hashDocument(doc);
		const docBytes = new TextEncoder().encode(JSON.stringify(doc));

		// Over 100 MB is refused for device-only.
		const tooBig = await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "doc_big",
					contentHash,
					language: "en",
					title: "Huge",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: 101_000_000,
			}),
		});
		expect(tooBig.status).toBe(413);

		// Announce valid document.
		const ann = await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "doc_1",
					contentHash,
					language: "en",
					title: "Synced Book",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: docBytes.byteLength,
			}),
		});
		expect(ann.status).toBe(200);
		expect(await ann.json()).toEqual({ status: "upload", id: "doc_1" });

		// Pending document cannot be downloaded before upload goes live.
		expect((await call("/api/sync/documents/doc_1", { cookie })).status).toBe(
			404,
		);

		// Hash mismatch is refused.
		const badUpload = await call("/api/sync/documents/doc_1", {
			method: "PUT",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(sampleDoc("Tampered text!")),
		});
		expect(badUpload.status).toBe(400);

		// The refused upload took its announce with it (R6): the device announces again.
		const again = await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "doc_1",
					contentHash,
					language: "en",
					title: "Synced Book",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: docBytes.byteLength,
			}),
		});
		expect(again.status).toBe(200);

		// Valid upload goes live and bumps cursor.
		const upload = await call("/api/sync/documents/doc_1", {
			method: "PUT",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(doc),
		});
		expect(upload.status).toBe(200);
		const { cursor } = (await upload.json()) as { cursor: string };
		expect(cursor).toMatch(/\.1$/);

		// Re-announcing same text under a new ID answers "already in your account as doc_1".
		const dup = await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "doc_2",
					contentHash,
					language: "en",
					title: "Same Text",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: docBytes.byteLength,
			}),
		});
		expect(dup.status).toBe(200);
		expect(await dup.json()).toEqual({ status: "exists", existingId: "doc_1" });

		// Download serves the live R2 object.
		const dl = await call("/api/sync/documents/doc_1", { cookie });
		expect(dl.status).toBe(200);
		expect(await dl.json()).toEqual(doc);

		// Pull returns the document and advances cursor.
		const pulled = await call("/api/sync/pull", { cookie });
		expect(pulled.status).toBe(200);
		const pullBody = (await pulled.json()) as {
			cursor: string;
			documents: { id: string }[];
		};
		expect(pullBody.documents.map((d) => d.id)).toEqual(["doc_1"]);

		// Export ("Download my data") now includes the live synced document from D1 + R2!
		const exported = await call("/api/account/export", {
			cookie,
			protocol: null,
		});
		expect(exported.status).toBe(200);
		const parsed = parseBackup(await exported.text());
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.backup.documents).toHaveLength(1);
			expect(parsed.backup.documents[0]?.id).toBe("doc_1");
		}
	});

	it("tombstone deletes only when contentHash matches, subtracts used_bytes, and wipe rotates generation", async () => {
		const { cookie, accountId } = await signIn("tomb@example.com");
		const doc = sampleDoc("Delete only on matching hash.");
		const contentHash = await hashDocument(doc);
		const docBytes = new TextEncoder().encode(JSON.stringify(doc));

		await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "doc_t",
					contentHash,
					language: "en",
					title: "T",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: docBytes.byteLength,
			}),
		});
		await call("/api/sync/documents/doc_t", {
			method: "PUT",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(doc),
		});

		// Tombstone with wrong contentHash does NOT delete the live document!
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				tombstones: [
					{ id: "doc_t", contentHash: "b".repeat(64), deletedAt: NOW + 1000 },
				],
			}),
		});
		expect((await call("/api/sync/documents/doc_t", { cookie })).status).toBe(
			200,
		);

		// Tombstone with matching contentHash deletes the document and subtracts used_bytes.
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				tombstones: [{ id: "doc_t", contentHash, deletedAt: NOW + 2000 }],
			}),
		});
		expect((await call("/api/sync/documents/doc_t", { cookie })).status).toBe(
			404,
		);
		const meter = await env.DB.prepare(
			"SELECT used_bytes FROM sync_accounts WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ used_bytes: number }>();
		expect(meter?.used_bytes).toBe(0);

		// Wipe rotates generation and purges R2 prefix.
		const beforePull = (await (
			await call("/api/sync/pull", { cookie })
		).json()) as { generation: string };
		const wiped = await call("/api/sync/wipe", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(wiped.status).toBe(200);
		const { generation: afterGen } = (await wiped.json()) as {
			generation: string;
		};
		expect(afterGen).not.toBe(beforePull.generation);

		// Stale pending announcements older than 24h are cleared by clearStaleUploads.
		await env.DB.prepare(
			`INSERT INTO sync_documents (
			   account_id, id, content_hash, language, title, byte_size, status, announced_at, seq
			 ) VALUES (?1, 'doc_stale', ?2, 'en', 'Stale', 100, 'pending', ?3, 0)`,
		)
			.bind(accountId, "c".repeat(64), NOW - 2 * 86_400_000)
			.run();
		expect(await clearStaleUploads(env, NOW - 86_400_000)).toBe(1);
	});

	it("blocks 1 GB quota bypass on losing upload, prevents duplicate tombstone meter drain, and paginates pull without skipping across tables (security gate)", async () => {
		const { cookie, accountId } = await signIn("sec-sync@example.com");
		const doc1 = sampleDoc("First doc.");
		const h1 = await hashDocument(doc1);
		const doc2 = sampleDoc("Second doc that exceeds cap.");
		const h2 = await hashDocument(doc2);

		// Upload doc1 cleanly.
		await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "d1",
					contentHash: h1,
					language: "en",
					title: "D1",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: 100,
			}),
		});
		expect(
			(
				await call("/api/sync/documents/d1", {
					method: "PUT",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify(doc1),
				})
			).status,
		).toBe(200);

		// C1: Announce d2, then saturate used_bytes near 1 GB before PUT so PUT loses the race.
		// d2 must never go live and the PUT returns 413; its announce is forgotten (issue 110, M4).
		await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				document: {
					id: "d2",
					contentHash: h2,
					language: "en",
					title: "D2",
					titleChangedAt: NOW,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: NOW,
				},
				byteSize: 100,
			}),
		});
		await env.DB.prepare(
			"UPDATE sync_accounts SET used_bytes = 999999990 WHERE account_id = ?1",
		)
			.bind(accountId)
			.run();
		expect(
			(
				await call("/api/sync/documents/d2", {
					method: "PUT",
					cookie,
					headers: { "content-type": "application/json" },
					body: JSON.stringify(doc2),
				})
			).status,
		).toBe(413);
		const d2Row = await env.DB.prepare(
			"SELECT status FROM sync_documents WHERE account_id = ?1 AND id = 'd2'",
		)
			.bind(accountId)
			.first<{ status: string }>();
		expect(d2Row).toBeNull();

		// C2: Duplicate tombstones in one push cannot drain used_bytes below the live docs' sum.
		await env.DB.prepare(
			"UPDATE sync_accounts SET used_bytes = (SELECT SUM(byte_size) FROM sync_documents WHERE account_id = ?1 AND status = 'live') WHERE account_id = ?1",
		)
			.bind(accountId)
			.run();
		const dupTombRes = await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				tombstones: [
					{ id: "d1", contentHash: h1, deletedAt: NOW + 1000 },
					{ id: "d1", contentHash: h1, deletedAt: NOW + 1000 },
					{ id: "d1", contentHash: h1, deletedAt: NOW + 1000 },
				],
			}),
		});
		expect(dupTombRes.status).toBe(200);
		const afterMeter = await env.DB.prepare(
			"SELECT used_bytes FROM sync_accounts WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ used_bytes: number }>();
		expect(afterMeter?.used_bytes).toBe(0);

		// H3: Push 2 sessions + 1 goal change, then pull with limit=1: page 1 must NOT skip session 2!
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sessions: [
					{
						id: "s1",
						documentId: null,
						date: "2026-12-10",
						startedAt: NOW,
						activeMs: 60000,
						wordsRead: 200,
						wpm: 200,
					},
					{
						id: "s2",
						documentId: null,
						date: "2026-12-10",
						startedAt: NOW + 1000,
						activeMs: 60000,
						wordsRead: 200,
						wpm: 200,
					},
				],
				dailyGoalChanges: [
					{
						id: "g1",
						minutes: 15,
						effectiveDate: "2026-12-10",
						changedAt: NOW,
					},
				],
			}),
		});
		const p1 = (await (
			await call("/api/sync/pull?limit=1", { cookie })
		).json()) as {
			cursor: string;
			hasMore: boolean;
			sessions: { id: string }[];
			dailyGoalChanges: { id: string }[];
		};
		expect(p1.hasMore).toBe(true);
		expect(p1.sessions.map((s) => s.id)).toEqual(["s1"]);
		expect(p1.dailyGoalChanges).toEqual([]);
		const p2 = (await (
			await call(
				`/api/sync/pull?limit=1&cursor=${encodeURIComponent(p1.cursor)}`,
				{
					cookie,
				},
			)
		).json()) as {
			hasMore: boolean;
			sessions: { id: string }[];
			dailyGoalChanges: { id: string }[];
		};
		expect(p2.sessions.map((s) => s.id)).toEqual(["s2"]);
		expect(p2.dailyGoalChanges.map((g) => g.id)).toEqual(["g1"]);
	});
});

describe("Custom Themes in Sync (ticket 98)", () => {
	const json = { "content-type": "application/json" };
	const ok = { limit: async () => ({ success: true }) };
	const bindings = { SYNC_LIMITER: ok, SYNC_PULL_LIMITER: ok };
	const theme = (name: string, paper = "#fef3dd") => ({
		name,
		family: "cozy",
		picks: { light: { paper }, dark: {} },
	});
	const pushAs =
		(cookie: string) =>
		(settings: Record<string, unknown>): Promise<Response> =>
			call("/api/sync/push", {
				cookie,
				method: "POST",
				headers: json,
				body: JSON.stringify({ settings }),
				bindings,
			});
	const pulledBy = async (cookie: string) =>
		(
			(await (await call("/api/sync/pull", { cookie, bindings })).json()) as {
				settings: Record<string, { value: unknown; changedAt: number }>;
			}
		).settings;

	it("keeps a well-formed theme and a deleted marker, and gives them back only to their Account", async () => {
		const { cookie } = await signIn("themes@example.com");
		const other = await signIn("other-themes@example.com");
		const push = pushAs(cookie);
		expect(
			(
				await push({
					"customTheme:t1": { value: theme("<b>Linen</b>"), changedAt: NOW },
					"customTheme:t2": { value: { deleted: true }, changedAt: NOW },
				})
			).status,
		).toBe(200);
		expect(await pulledBy(cookie)).toEqual({
			"customTheme:t1": { value: theme("<b>Linen</b>"), changedAt: NOW },
			"customTheme:t2": { value: { deleted: true }, changedAt: NOW },
		});
		expect(await pulledBy(other.cookie)).toEqual({});
	});

	it("refuses a malformed or oversized theme, or a theme key with a bad id, and stores none of the push", async () => {
		const { cookie } = await signIn("bad-themes@example.com");
		const push = pushAs(cookie);
		const good = { value: theme("Linen"), changedAt: NOW };
		const bad: Record<string, unknown>[] = [
			{
				"customTheme:t1": {
					value: { ...theme("Linen"), extra: 1 },
					changedAt: NOW,
				},
			},
			{
				"customTheme:t1": {
					value: { ...theme("Linen"), family: "night" },
					changedAt: NOW,
				},
			},
			{ "customTheme:t1": { value: theme("L".repeat(41)), changedAt: NOW } },
			{ "customTheme:t1": { value: theme("Linen", "#fff"), changedAt: NOW } },
			{
				"customTheme:t1": {
					value: theme("Linen", "x".repeat(100_000)),
					changedAt: NOW,
				},
			},
			{ "customTheme:t1": { value: { deleted: false }, changedAt: NOW } },
			{ "customTheme:t1": { value: theme("Linen"), changedAt: "now" } },
			{ "customTheme:t1": { value: theme("Linen") } },
			{ "customTheme:../t1": good },
			{ "customTheme:": good },
			{ [`customTheme:${"x".repeat(65)}`]: good },
		];
		for (const settings of bad) {
			const res = await push({
				wpm: { value: 400, changedAt: NOW },
				...settings,
			});
			expect(res.status, JSON.stringify(settings).slice(0, 80)).toBe(400);
		}
		// Prototype-named keys, as JSON sends them.
		for (const body of [
			'{"settings":{"customTheme:t1":{"value":{"name":"A","family":"cozy","picks":{"light":{},"dark":{}},"__proto__":{"x":1}},"changedAt":1}}}',
			'{"settings":{"customTheme:t1":{"value":{"name":"A","family":"cozy","picks":{"light":{"__proto__":"#000000"},"dark":{}}},"changedAt":1}}}',
		]) {
			const res = await call("/api/sync/push", {
				cookie,
				method: "POST",
				headers: json,
				body,
				bindings,
			});
			expect(res.status).toBe(400);
		}
		expect(await pulledBy(cookie)).toEqual({});
	});

	it("keeps a deleted theme deleted when a device that was offline sends a later edit", async () => {
		const { cookie } = await signIn("deleted-theme@example.com");
		const push = pushAs(cookie);
		await push({ "customTheme:t1": { value: theme("Linen"), changedAt: NOW } });
		await push({
			"customTheme:t1": { value: { deleted: true }, changedAt: NOW + 1 },
		});
		expect(
			(
				await push({
					"customTheme:t1": {
						value: theme("Linen", "#000000"),
						changedAt: NOW + 9,
					},
				})
			).status,
		).toBe(200);
		expect((await pulledBy(cookie))["customTheme:t1"]?.value).toEqual({
			deleted: true,
		});
	});

	/** Rows straight into D1, past what a push would check: `live` themes, then `deleted` markers. */
	const holdThemes = (accountId: string, live: number, deleted = 0) =>
		env.DB.batch(
			Array.from({ length: live + deleted }, (_, n) =>
				env.DB.prepare(
					`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
					 VALUES (?1, ?2, ?3, ?4, 0)`,
				).bind(
					accountId,
					`customTheme:held${n}`,
					JSON.stringify(n < live ? theme(`Held ${n}`) : { deleted: true }),
					NOW,
				),
			),
		);
	const leftOut = async (res: Response) =>
		((await res.json()) as { leftOut?: string[] }).leftOut;

	it("past the cap on live themes, leaves a new theme out and names it, but still takes edits, deletes and every other record", async () => {
		const { MAX_LIVE_THEMES } = await import("../src/sync");
		const { cookie, accountId } = await signIn("full-themes@example.com");
		const push = pushAs(cookie);
		// The Account's Sync row first.
		await push({ wpm: { value: 300, changedAt: NOW } });
		await holdThemes(accountId, MAX_LIVE_THEMES, 5);
		const res = await push({
			wpm: { value: 420, changedAt: NOW + 1 },
			"customTheme:new": { value: theme("New"), changedAt: NOW + 1 },
			"customTheme:held0": { value: theme("Edited"), changedAt: NOW + 1 },
			"customTheme:held2": { value: { deleted: true }, changedAt: NOW + 1 },
			"customTheme:gone": { value: { deleted: true }, changedAt: NOW + 1 },
		});
		expect(res.status).toBe(200);
		expect(await leftOut(res)).toEqual(["customTheme:new"]);
		const pulled = await pulledBy(cookie);
		expect(pulled.wpm?.value).toBe(420);
		expect(pulled["customTheme:new"]).toBeUndefined();
		expect(pulled["customTheme:held0"]?.value).toEqual(theme("Edited"));
		expect(pulled["customTheme:held2"]?.value).toEqual({ deleted: true });
		// Deleted markers have their own cap: this one is well under it.
		expect(pulled["customTheme:gone"]?.value).toEqual({ deleted: true });
	});

	it("counts deleted markers apart, to their own cap, and always lets a live theme be deleted", async () => {
		const { MAX_DELETED_THEMES } = await import("../src/sync");
		const { cookie, accountId } = await signIn("many-deleted@example.com");
		const push = pushAs(cookie);
		await push({ wpm: { value: 300, changedAt: NOW } });
		await holdThemes(accountId, 1, MAX_DELETED_THEMES);
		const res = await push({
			"customTheme:fresh": { value: theme("Fresh"), changedAt: NOW + 1 },
			"customTheme:gone": { value: { deleted: true }, changedAt: NOW + 1 },
			"customTheme:held0": { value: { deleted: true }, changedAt: NOW + 1 },
		});
		expect(res.status).toBe(200);
		expect(await leftOut(res)).toEqual(["customTheme:gone"]);
		const pulled = await pulledBy(cookie);
		expect(pulled["customTheme:fresh"]?.value).toEqual(theme("Fresh"));
		expect(pulled["customTheme:gone"]).toBeUndefined();
		expect(pulled["customTheme:held0"]?.value).toEqual({ deleted: true });
	});

	it("takes new themes up to the cap and no further in one push, and names those it left out", async () => {
		const { MAX_LIVE_THEMES } = await import("../src/sync");
		const { cookie, accountId } = await signIn("nearly-full@example.com");
		const push = pushAs(cookie);
		await push({ wpm: { value: 300, changedAt: NOW } });
		await holdThemes(accountId, MAX_LIVE_THEMES - 1);
		const res = await push({
			"customTheme:a": { value: theme("A"), changedAt: NOW },
			"customTheme:b": { value: theme("B"), changedAt: NOW },
		});
		expect(res.status).toBe(200);
		const out = (await leftOut(res)) ?? [];
		expect(out).toHaveLength(1);
		const pulled = await pulledBy(cookie);
		const kept = ["customTheme:a", "customTheme:b"].filter(
			(key) => key in pulled,
		);
		expect([...kept, ...out].sort()).toEqual([
			"customTheme:a",
			"customTheme:b",
		]);
	});

	it("names nothing left out when every theme was taken", async () => {
		const { cookie } = await signIn("few-themes@example.com");
		const res = await pushAs(cookie)({
			"customTheme:a": { value: theme("A"), changedAt: NOW },
		});
		expect(await leftOut(res)).toEqual([]);
	});

	// Security review of ticket 98, L1.
	it("refuses a setting time that is not a whole number from 0 to the latest a clock can read", async () => {
		const { cookie } = await signIn("setting-times@example.com");
		const push = pushAs(cookie);
		for (const changedAt of [-1, 1.5, 8.64e15 + 1, 1e300]) {
			for (const key of ["wpm", "customTheme:t1"]) {
				const value = key === "wpm" ? 400 : theme("Linen");
				const res = await push({ [key]: { value, changedAt } });
				expect(res.status, `${key} at ${changedAt}`).toBe(400);
			}
		}
		expect(await pulledBy(cookie)).toEqual({});
		const latest = await push({
			wpm: { value: 400, changedAt: 8.64e15 },
		});
		expect(latest.status).toBe(200);
	});

	it("deletes the Account's themes when Sync is turned off, and puts them in Download my data", async () => {
		const { cookie, accountId } = await signIn("export-themes@example.com");
		const push = pushAs(cookie);
		await push({
			"customTheme:t1": { value: theme('Linen "</script>'), changedAt: NOW },
		});
		const exported = await call("/api/account/export", { cookie });
		expect(exported.headers.get("content-type")).toContain("application/json");
		const text = await exported.text();
		expect(parseBackup(text).ok).toBe(true);
		const raw = JSON.parse(text) as {
			settings: { key: string; value: unknown }[];
		};
		expect(raw.settings).toContainEqual(
			expect.objectContaining({
				key: "customTheme:t1",
				value: theme('Linen "</script>'),
			}),
		);
		const off = await call("/api/sync/consent", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ consent: "off" }),
		});
		expect(off.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_settings WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});
});
