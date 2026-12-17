import { env } from "cloudflare:workers";
import { type Document, hashDocument } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { call, NOW, signIn, useSyncHarness } from "./sync-harness";

// The Sync consent screen's answer lives on the Account (ticket 54, copy in ticket 56): asked
// once per Account, and no Sync route stores or serves anything until the answer is "on".

useSyncHarness();

const json = { "content-type": "application/json" };

const answer = (cookie: string, consent: unknown) =>
	call("/api/sync/consent", {
		method: "POST",
		cookie,
		headers: json,
		body: JSON.stringify({ consent }),
	});

const session = (id: string) => ({
	id,
	documentId: null,
	date: "2026-12-10",
	startedAt: NOW,
	activeMs: 1000,
	wordsRead: 10,
	wpm: 300,
});

const rows = async (table: string, accountId: string) =>
	(
		await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = ?1`,
		)
			.bind(accountId)
			.first<{ n: number }>()
	)?.n;

/**
 * Bindings whose rate limiter, the last step of the Sync gate, turns Sync off before letting
 * the request on: the consent check has passed, the server copy is wiped, then the request
 * goes on to write. `after` runs once the withdrawal is done.
 */
const withdrawnMidRequest = (
	cookie: string,
	after: () => Promise<void> = async () => {},
) => {
	const limiter = {
		limit: async () => {
			expect((await answer(cookie, "off")).status).toBe(200);
			await after();
			return { success: true };
		},
	};
	// Pulls and texts count against their own limiters: whichever it is, it is the last step.
	return {
		SYNC_LIMITER: limiter,
		SYNC_TEXT_LIMITER: limiter,
		SYNC_PULL_LIMITER: limiter,
	};
};

/** The consent read, without the Account ID it always carries (asserted on its own). */
const read = async (cookie: string) => {
	const res = await call("/api/sync/consent", { cookie });
	const { account: _, ...body } = (await res.json()) as {
		consent?: unknown;
		account?: unknown;
	};
	return { status: res.status, body };
};

describe("the Account's Sync consent", () => {
	it("is unanswered for a new Account, and keeps the answer it is given", async () => {
		const { cookie } = await signIn("new@example.com", { consent: null });
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: null },
		});
		expect((await answer(cookie, "on")).status).toBe(200);
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: "on" },
		});
	});

	it("tells the app when the plan has no Sync, so it neither starts nor asks", async () => {
		const { cookie, accountId } = await signIn("free@example.com", {
			plus: false,
			consent: null,
		});
		const res = await call("/api/sync/consent", { cookie });
		expect(await res.json()).toEqual({
			sync: false,
			consent: null,
			account: accountId,
		});
	});

	it("names the signed-in Account, so a shared device keeps two Accounts apart", async () => {
		const a = await signIn("a@example.com");
		const b = await signIn("b@example.com");
		const accountOf = async (cookie: string) =>
			(
				(await (await call("/api/sync/consent", { cookie })).json()) as {
					account?: unknown;
				}
			).account;
		expect(await accountOf(a.cookie)).toBe(a.accountId);
		expect(await accountOf(b.cookie)).toBe(b.accountId);
	});

	it("keeps 'Not now' on the Account, so another device does not ask again", async () => {
		const { cookie } = await signIn("later@example.com", { consent: null });
		expect((await answer(cookie, "off")).status).toBe(200);
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: "off" },
		});
	});

	it("needs a sign-in, a same-site JSON request and a known answer", async () => {
		const { cookie } = await signIn("strict@example.com", { consent: null });
		expect((await call("/api/sync/consent")).status).toBe(401);
		expect(
			(
				await call("/api/sync/consent", {
					method: "POST",
					headers: json,
					body: JSON.stringify({ consent: "on" }),
				})
			).status,
		).toBe(401);
		expect(
			(
				await call("/api/sync/consent", {
					method: "POST",
					cookie,
					headers: { ...json, origin: "https://evil.example" },
					body: JSON.stringify({ consent: "on" }),
				})
			).status,
		).toBe(403);
		expect(
			(
				await call("/api/sync/consent", {
					method: "POST",
					cookie,
					headers: { "content-type": "text/plain" },
					body: JSON.stringify({ consent: "on" }),
				})
			).status,
		).toBe(415);
		expect(
			(
				await call("/api/sync/consent", {
					cookie,
					headers: { "sec-fetch-site": "cross-site" },
				})
			).status,
		).toBe(403);
		for (const bad of ["yes", true, null, 1]) {
			expect((await answer(cookie, bad)).status).toBe(400);
		}
		expect(
			(await call("/api/sync/consent", { method: "DELETE", cookie })).status,
		).toBe(405);
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: null },
		});
	});

	it("records no address or browser details, only the answer and its time", async () => {
		const { cookie, accountId } = await signIn("plain@example.com", {
			consent: null,
		});
		await answer(cookie, "on");
		const row = await env.DB.prepare(
			"SELECT * FROM sync_consent WHERE account_id = ?1",
		)
			.bind(accountId)
			.first();
		expect(row).toEqual({
			account_id: accountId,
			consent: "on",
			changed_at: NOW,
		});
	});

	it("goes with the Account when it is deleted", async () => {
		const { accountId } = await signIn("gone@example.com");
		await env.DB.prepare("DELETE FROM auth_accounts WHERE id = ?1")
			.bind(accountId)
			.run();
		const row = await env.DB.prepare(
			"SELECT 1 FROM sync_consent WHERE account_id = ?1",
		)
			.bind(accountId)
			.first();
		expect(row).toBeNull();
	});
});

describe("Sync without consent", () => {
	const routes = [
		{ path: "/api/sync/pull", method: "GET" },
		{ path: "/api/sync/push", method: "POST" },
		{ path: "/api/sync/announce", method: "POST" },
		{ path: "/api/sync/documents/doc-1", method: "PUT" },
		{ path: "/api/sync/documents/doc-1", method: "GET" },
	];

	it("is refused on every route that stores or serves Sync data, before and after 'Not now'", async () => {
		for (const consent of [null, "off"] as const) {
			const { cookie } = await signIn(`no-${consent}@example.com`, { consent });
			for (const { path, method } of routes) {
				const res = await call(path, {
					method,
					cookie,
					headers: json,
					...(method === "GET" ? {} : { body: "{}" }),
				});
				expect(res.status, `${method} ${path}`).toBe(403);
				expect(await res.json()).toEqual({ error: "sync_off" });
			}
		}
	});

	it("leaves Server Voices working after 'Not now'", async () => {
		const { cookie } = await signIn("voices@example.com", { consent: "off" });
		const plan = (await (await call("/api/plan", { cookie })).json()) as {
			features: Record<string, boolean>;
		};
		expect(plan.features.serverVoices).toBe(true);
		expect((await call("/api/voice/usage", { cookie })).status).toBe(200);
	});
});

describe("turning Sync off", () => {
	it("deletes the server copy at once when an Account that said yes says no", async () => {
		const { cookie, accountId } = await signIn("withdraw@example.com");
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: json,
			body: JSON.stringify({
				documents: [],
				uploads: [],
				tombstones: [],
				sessions: [
					{
						id: "s1",
						documentId: null,
						date: "2026-12-10",
						startedAt: NOW,
						activeMs: 1000,
						wordsRead: 10,
						wpm: 300,
					},
				],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
			}),
		});
		const count = async () =>
			(
				await env.DB.prepare(
					"SELECT COUNT(*) AS n FROM sync_sessions WHERE account_id = ?1",
				)
					.bind(accountId)
					.first<{ n: number }>()
			)?.n;
		expect(await count()).toBe(1);
		expect((await answer(cookie, "off")).status).toBe(200);
		expect(await count()).toBe(0);
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: "off" },
		});
	});

	it("wipes again on a later 'off', whatever the answer before it", async () => {
		const { cookie, accountId } = await signIn("late@example.com");
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: json,
			body: JSON.stringify({ sessions: [session("s-late")] }),
		});
		// A server copy left under "off", as a write that raced the withdrawal would leave it.
		await env.DB.prepare(
			"UPDATE sync_consent SET consent = 'off' WHERE account_id = ?1",
		)
			.bind(accountId)
			.run();
		expect(await rows("sync_sessions", accountId)).toBe(1);
		expect((await answer(cookie, "off")).status).toBe(200);
		expect(await rows("sync_sessions", accountId)).toBe(0);
	});

	it("through the wipe route also records the Account's answer as off", async () => {
		const { cookie } = await signIn("wipe-off@example.com");
		expect(
			(
				await call("/api/sync/wipe", {
					method: "POST",
					cookie,
					headers: json,
					body: "{}",
				})
			).status,
		).toBe(200);
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: "off" },
		});
	});
});

describe("Sync turned off while a request is under way", () => {
	const text = {
		version: 1,
		blocks: [{ kind: "paragraph", text: "Raced.", spans: [] }],
	};
	const meta = async (id: string) => ({
		id,
		contentHash: await hashDocument(text as Document),
		language: "en",
		title: "Raced",
		titleChangedAt: NOW,
		languageOverride: null,
		languageOverrideChangedAt: 0,
		position: { block: 0, offset: 0 },
		progress: 0,
		positionChangedAt: NOW,
	});

	it("stores nothing a push sends after the consent check passed", async () => {
		const { cookie, accountId } = await signIn("race-push@example.com");
		await call("/api/sync/push", {
			method: "POST",
			cookie,
			headers: json,
			body: JSON.stringify({
				sessions: [session("s-race")],
				settings: { libraryLineHidden: { value: true, changedAt: NOW } },
				dailyGoalChanges: [
					{
						id: "g1",
						minutes: 10,
						effectiveDate: "2026-12-10",
						changedAt: NOW,
					},
				],
				trainingResults: [
					{ id: "t1", kind: "flash", completedAt: NOW, scores: { a: 1 } },
				],
			}),
			bindings: withdrawnMidRequest(cookie),
		});
		for (const table of [
			"sync_sessions",
			"sync_settings",
			"sync_daily_goals",
			"sync_training_results",
		]) {
			expect(await rows(table, accountId), table).toBe(0);
		}
		expect(await read(cookie)).toEqual({
			status: 200,
			body: { sync: true, consent: "off" },
		});
	});

	it("announces nothing after the consent check passed", async () => {
		const { cookie, accountId } = await signIn("race-announce@example.com");
		const res = await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: json,
			body: JSON.stringify({ document: await meta("d-race"), byteSize: 100 }),
			bindings: withdrawnMidRequest(cookie),
		});
		expect(res.status).toBe(403);
		expect(await rows("sync_documents", accountId)).toBe(0);
	});

	it("never puts an upload live after Sync was turned off", async () => {
		const { cookie, accountId } = await signIn("race-upload@example.com");
		const doc = await meta("d-up");
		const res = await call("/api/sync/documents/d-up", {
			method: "PUT",
			cookie,
			headers: json,
			body: JSON.stringify(text),
			bindings: withdrawnMidRequest(cookie, async () => {
				// An announcement that landed after the wipe, waiting for its upload.
				await env.DB.prepare(
					`INSERT INTO sync_documents (
					   account_id, id, content_hash, language, title, title_changed_at,
					   language_override, language_override_changed_at,
					   pos_block, pos_offset, progress, position_changed_at,
					   byte_size, status, announced_at, seq
					 ) VALUES (?1, ?2, ?3, 'en', 'Raced', ?4, NULL, 0, 0, 0, 0, ?4, 100, 'pending', ?4, 0)`,
				)
					.bind(accountId, doc.id, doc.contentHash, NOW)
					.run();
			}),
		});
		expect(res.status).toBe(403);
		const live = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sync_documents WHERE account_id = ?1 AND status = 'live'",
		)
			.bind(accountId)
			.first<{ n: number }>();
		expect(live?.n).toBe(0);
	});
});

describe("a consent answer from a tab on another Account (issue 113, N4)", () => {
	it("is refused before anything changes, so a stale tab cannot wipe this Account's copy", async () => {
		const a = await signIn("consent-a@example.com");
		const b = await signIn("consent-b@example.com");
		// A tab that showed A's settings, while B's session is the one signed in.
		const stale = await call("/api/sync/consent", {
			method: "POST",
			cookie: b.cookie,
			account: a.accountId,
			headers: json,
			body: JSON.stringify({ consent: "off" }),
		});
		expect(stale.status).toBe(409);
		expect(await stale.json()).toEqual({ error: "account_changed" });
		const read = await call("/api/sync/consent", { cookie: b.cookie });
		expect(await read.json()).toMatchObject({ consent: "on" });
	});

	it("is refused without the Account it was shown for", async () => {
		const { cookie } = await signIn("consent-none@example.com");
		const res = await call("/api/sync/consent", {
			method: "POST",
			cookie,
			account: null,
			headers: json,
			body: JSON.stringify({ consent: "off" }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ error: "account_missing" });
	});
});
