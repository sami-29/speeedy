/// <reference path="../worker-configuration.d.ts" />
import { env } from "cloudflare:workers";
import { DELETED_RETYPE_PLACE, retypePlaceKey } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { MAX_RETYPE_PLACES } from "../src/sync";
import { call, NOW, signIn, UNLIMITED, useSyncHarness } from "./sync-harness";

// Retype typing places in Sync (ticket 124): one setting key per document content hash,
// strictly validated, scoped to the Account, and capped at 1,000 keys per Account.

useSyncHarness();

const json = { "content-type": "application/json" };
const hash = (n: number) => n.toString(16).padStart(64, "0");
const KEY = retypePlaceKey(hash(1));
const ok = { limit: async () => ({ success: true }) };
const bindings = { ...UNLIMITED, SYNC_LIMITER: ok, SYNC_PULL_LIMITER: ok };

const place = (offset = 10, finishedWords = 2) => ({ offset, finishedWords });
const live = (offset = 10, changedAt = NOW) => ({
	value: place(offset),
	changedAt,
});

const pushAs =
	(cookie: string) =>
	(body: Record<string, unknown>, extra = {}): Promise<Response> =>
		call("/api/sync/push", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify(body),
			bindings,
			...extra,
		});

const pulledBy = async (cookie: string) =>
	(
		(await (await call("/api/sync/pull", { cookie, bindings })).json()) as {
			settings: Record<string, { value: unknown; changedAt: number }>;
		}
	).settings;

const leftOut = async (res: Response) =>
	((await res.json()) as { leftOut?: string[] }).leftOut;

describe("typing places in Sync", () => {
	it("keeps a well-formed place and a deleted marker, and shows them only to their Account", async () => {
		const { cookie } = await signIn("places@example.com");
		const other = await signIn("other-places@example.com");
		const res = await pushAs(cookie)({
			settings: {
				[KEY]: live(),
				[retypePlaceKey(hash(2))]: {
					value: { ...DELETED_RETYPE_PLACE },
					changedAt: NOW,
				},
			},
		});
		expect(res.status).toBe(200);
		expect(await pulledBy(cookie)).toEqual({
			[KEY]: live(),
			[retypePlaceKey(hash(2))]: {
				value: { deleted: true },
				changedAt: NOW,
			},
		});
		expect(await pulledBy(other.cookie)).toEqual({});

		// Another Account can hold its own place under the same key without changing this one.
		const theirs = await pushAs(other.cookie)({
			settings: { [KEY]: live(30, NOW + 1) },
		});
		expect(theirs.status).toBe(200);
		expect((await pulledBy(cookie))[KEY]).toEqual(live());
		expect((await pulledBy(other.cookie))[KEY]).toEqual(live(30, NOW + 1));
	});

	it("refuses a malformed or oversized key or place, and stores none of the push", async () => {
		const { cookie } = await signIn("bad-places@example.com");
		const push = pushAs(cookie);
		const good = { ...live() };
		const bad: Record<string, unknown>[] = [
			{ [KEY]: { value: { ...place(), extra: 1 }, changedAt: NOW } },
			{ [KEY]: { value: { offset: 1 }, changedAt: NOW } },
			{ [KEY]: { value: { offset: -1, finishedWords: 0 }, changedAt: NOW } },
			{ [KEY]: { value: { offset: 1.5, finishedWords: 0 }, changedAt: NOW } },
			{
				[KEY]: {
					value: { offset: Number.MAX_SAFE_INTEGER + 1, finishedWords: 0 },
					changedAt: NOW,
				},
			},
			{ [KEY]: { value: null, changedAt: NOW } },
			{ [KEY]: { value: { deleted: false }, changedAt: NOW } },
			{ [KEY]: { value: { deleted: true, extra: 1 }, changedAt: NOW } },
			{ [KEY]: { value: place(), changedAt: -1 } },
			{ [KEY]: { value: place(), changedAt: 1.5 } },
			{ [KEY]: { value: place(), changedAt: "now" } },
			{ [KEY]: { value: place() } },
			{ "retypePlace:": good },
			{ "retypePlace:abc": good },
			{ [retypePlaceKey("A".repeat(64))]: good },
			{ [retypePlaceKey("b".repeat(63))]: good },
			{ [retypePlaceKey("b".repeat(65))]: good },
		];
		for (const settings of bad) {
			const res = await push({
				wpm: { value: 400, changedAt: NOW },
				settings,
			});
			expect(res.status, JSON.stringify(settings).slice(0, 90)).toBe(400);
		}
		// Prototype-named fields in the place are refused too.
		for (const body of [
			`{"settings":{"${KEY}":{"value":{"offset":0,"finishedWords":0,"__proto__":{"x":1}},"changedAt":${NOW}}}}`,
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

	it("caps an Account at 1,000 place keys: new ones stay out, and the rest of the push lands", async () => {
		const { cookie, accountId } = await signIn("full-places@example.com");
		const push = pushAs(cookie);
		await push({ settings: { wpm: { value: 300, changedAt: NOW } } });
		await env.DB.batch(
			Array.from({ length: MAX_RETYPE_PLACES }, (_, n) =>
				env.DB.prepare(
					`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
					 VALUES (?1, ?2, ?3, ?4, 0)`,
				).bind(
					accountId,
					retypePlaceKey(hash(n + 10)),
					JSON.stringify(place(n)),
					NOW,
				),
			),
		);
		const newKey = retypePlaceKey(hash(1));
		const editedKey = retypePlaceKey(hash(10));
		const deletedKey = retypePlaceKey(hash(11));
		const res = await push({
			settings: {
				wpm: { value: 420, changedAt: NOW + 1 },
				[newKey]: live(50, NOW + 1),
				[editedKey]: live(999, NOW + 1),
				[deletedKey]: {
					value: { ...DELETED_RETYPE_PLACE },
					changedAt: NOW + 1,
				},
			},
			sessions: [
				{
					id: "s1",
					documentId: null,
					date: "2027-01-02",
					startedAt: NOW,
					activeMs: 1000,
					wordsRead: 10,
					wpm: 300,
				},
			],
		});
		expect(res.status).toBe(200);
		expect(await leftOut(res)).toEqual([newKey]);
		const pulled = await pulledBy(cookie);
		expect(pulled.wpm?.value).toBe(420);
		expect(pulled[newKey]).toBeUndefined();
		expect(pulled[editedKey]?.value).toEqual(place(999));
		expect(pulled[deletedKey]?.value).toEqual({ deleted: true });
		const session = await env.DB.prepare(
			"SELECT 1 FROM sync_sessions WHERE account_id = ?1 AND id = 's1'",
		)
			.bind(accountId)
			.first();
		expect(session).not.toBeNull();
	});

	it("takes new places up to the cap and no further in one push, naming those left out", async () => {
		const { cookie, accountId } = await signIn(
			"nearly-full-places@example.com",
		);
		const push = pushAs(cookie);
		await push({ settings: { wpm: { value: 300, changedAt: NOW } } });
		await env.DB.batch(
			Array.from({ length: MAX_RETYPE_PLACES - 1 }, (_, n) =>
				env.DB.prepare(
					`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
					 VALUES (?1, ?2, ?3, ?4, 0)`,
				).bind(
					accountId,
					retypePlaceKey(hash(n + 100)),
					JSON.stringify(place(n)),
					NOW,
				),
			),
		);
		const a = retypePlaceKey(hash(1));
		const b = retypePlaceKey(hash(2));
		const res = await push({
			settings: { [a]: live(10), [b]: live(20) },
		});
		expect(res.status).toBe(200);
		const out = (await leftOut(res)) ?? [];
		expect(out).toHaveLength(1);
		const pulled = await pulledBy(cookie);
		expect(
			[...Object.keys(pulled).filter((k) => k === a || k === b), ...out].sort(),
		).toEqual([a, b].sort());
	});

	it("names nothing left out when every place was taken", async () => {
		const { cookie } = await signIn("few-places@example.com");
		const res = await pushAs(cookie)({ settings: { [KEY]: live() } });
		expect(await leftOut(res)).toEqual([]);
	});

	it("keeps the Account's place when an older app pushes its settings without it", async () => {
		const { cookie } = await signIn("older-app-places@example.com");
		const push = pushAs(cookie);
		await push({
			settings: { [KEY]: live(), wpm: { value: 300, changedAt: NOW } },
		});
		// An app that does not know the typing-place key sends only the settings it knows.
		const old = await push({
			settings: { wpm: { value: 420, changedAt: NOW + 1 } },
		});
		expect(old.status).toBe(200);
		expect(await pulledBy(cookie)).toEqual({
			[KEY]: live(),
			wpm: { value: 420, changedAt: NOW + 1 },
		});
	});

	it("exports places in Download my data, and deletes them when Sync turns off", async () => {
		const { cookie, accountId } = await signIn("export-places@example.com");
		await pushAs(cookie)({ settings: { [KEY]: live() } });
		const exported = await call("/api/account/export", { cookie });
		expect(exported.status).toBe(200);
		const raw = JSON.parse(await exported.text()) as {
			settings: { key: string; value: unknown }[];
		};
		expect(raw.settings).toContainEqual(
			expect.objectContaining({
				key: KEY,
				value: place(),
			}),
		);
		const off = await call("/api/sync/consent", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ consent: "off" }),
			bindings,
		});
		expect(off.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_settings WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});

	it("is deleted with the Account", async () => {
		const { cookie, accountId } = await signIn("delete-place@example.com", {
			plus: false,
		});
		await env.DB.prepare(
			`INSERT INTO sync_settings (account_id, key, value_json, changed_at, seq)
			 VALUES (?1, ?2, ?3, ?4, 0)`,
		)
			.bind(accountId, KEY, JSON.stringify(place()), NOW)
			.run();
		const res = await call("/api/account/delete", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ confirm: true }),
		});
		expect(res.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_settings WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});
});
