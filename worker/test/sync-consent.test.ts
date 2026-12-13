import { env } from "cloudflare:workers";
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

const read = async (cookie: string) => {
	const res = await call("/api/sync/consent", { cookie });
	return {
		status: res.status,
		body: (await res.json()) as { consent?: unknown },
	};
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
		const { cookie } = await signIn("free@example.com", {
			plus: false,
			consent: null,
		});
		const res = await call("/api/sync/consent", { cookie });
		expect(await res.json()).toEqual({ sync: false, consent: null });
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
