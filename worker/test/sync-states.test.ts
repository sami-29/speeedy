import { env } from "cloudflare:workers";
import { type Document, hashDocument } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { accountR2Prefix } from "../src/account";
import { call, NOW, signIn, UNLIMITED, useSyncHarness } from "./sync-harness";

// Ticket 56: where Sync stands. A paused Account learns when Plus ended and how long its synced
// copy is kept; turning Sync off leaves nothing on the server, texts included; and the Listen
// preferences sync with only a known Server Voice.

useSyncHarness();

const json = { "content-type": "application/json" };
const DAY = 24 * 60 * 60 * 1000;

/** Plus that ended `daysAgo` days before NOW, as the daily Cron records it. */
async function endPlus(accountId: string, daysAgo: number) {
	await env.DB.prepare(
		"UPDATE billing_entitlements SET status = 'ended', ended_at = ?2, period_end = ?2 WHERE account_id = ?1",
	)
		.bind(accountId, NOW - daysAgo * DAY)
		.run();
}

describe("Sync when Plus has ended (ticket 56)", () => {
	it("refuses every Sync call, saying when Plus ended and until when the synced copy is kept", async () => {
		const { cookie, accountId } = await signIn("ended@example.com");
		await endPlus(accountId, 5);
		const refused = await call("/api/sync/pull", { cookie });
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({
			error: "plus_inactive",
			endedAt: NOW - 5 * DAY,
			keptUntil: NOW - 5 * DAY + 30 * DAY,
		});
		const pushed = await call("/api/sync/push", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({}),
		});
		expect(await pushed.json()).toMatchObject({
			error: "plus_inactive",
			endedAt: NOW - 5 * DAY,
		});
	});

	it("tells the account page the same dates with the consent read", async () => {
		const { cookie, accountId } = await signIn("ended-read@example.com");
		await endPlus(accountId, 2);
		const read = await call("/api/sync/consent", { cookie });
		expect(await read.json()).toMatchObject({
			sync: false,
			consent: "on",
			plusEnded: { endedAt: NOW - 2 * DAY, keptUntil: NOW + 28 * DAY },
		});
	});

	it("dates a lapsed period that the Cron has not marked yet from the end of its grace", async () => {
		const { cookie, accountId } = await signIn("lapsed@example.com");
		const periodEnd = NOW - 10 * DAY;
		await env.DB.prepare(
			"UPDATE billing_entitlements SET period_end = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, periodEnd)
			.run();
		const refused = await call("/api/sync/pull", { cookie });
		expect(refused.status).toBe(403);
		const body = (await refused.json()) as { endedAt: number };
		expect(body.endedAt).toBe(periodEnd + 3 * DAY);
	});

	it("gives no dates to an Account that never had Plus", async () => {
		const { cookie } = await signIn("never@example.com", { plus: false });
		const refused = await call("/api/sync/pull", { cookie });
		expect(await refused.json()).toEqual({ error: "plus_inactive" });
		const read = await call("/api/sync/consent", { cookie });
		expect(await read.json()).not.toHaveProperty("plusEnded");
	});
});

describe("Turning Sync off (ticket 56)", () => {
	it("deletes every text the account held, not only its records", async () => {
		const { cookie, accountId } = await signIn("texts-off@example.com");
		const doc: Document = {
			version: 1,
			blocks: [{ kind: "paragraph", text: "A text to wipe.", spans: [] }],
		};
		const body = JSON.stringify(doc);
		const document = {
			id: "doc_off",
			contentHash: await hashDocument(doc),
			language: "en",
			title: "Off",
			titleChangedAt: 0,
			languageOverride: null,
			languageOverrideChangedAt: 0,
			position: { block: 0, offset: 0 },
			progress: 0,
			positionChangedAt: 0,
		};
		const announced = await call("/api/sync/announce", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({
				document,
				byteSize: new TextEncoder().encode(body).length,
			}),
			bindings: UNLIMITED,
		});
		expect(announced.status).toBe(200);
		const put = await call("/api/sync/documents/doc_off", {
			cookie,
			method: "PUT",
			headers: json,
			body,
			bindings: UNLIMITED,
		});
		expect(put.status).toBe(200);
		const stored = async () =>
			(await env.SYNC_BUCKET.list({ prefix: accountR2Prefix(accountId) }))
				.objects.length;
		expect(await stored()).toBe(1);

		const off = await call("/api/sync/consent", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ consent: "off" }),
		});
		expect(off.status).toBe(200);
		expect(await stored()).toBe(0);
		const rows = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sync_documents WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ n: number }>();
		expect(rows?.n).toBe(0);
	});
});

describe("The Listen preferences that sync (ticket 49, issue 56)", () => {
	const push = (cookie: string, settings: Record<string, unknown>) =>
		call("/api/sync/push", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ settings }),
		});

	it("keep the Server Voice and the voice speed", async () => {
		const { cookie } = await signIn("voice@example.com");
		const pushed = await push(cookie, {
			serverVoice: { value: "bf_emma", changedAt: NOW },
			voiceRate: { value: 1.2, changedAt: NOW },
		});
		expect(pushed.status).toBe(200);
		const pulled = (await (
			await call("/api/sync/pull", { cookie })
		).json()) as {
			settings: Record<string, unknown>;
		};
		expect(pulled.settings).toEqual({
			serverVoice: { value: "bf_emma", changedAt: NOW },
			voiceRate: { value: 1.2, changedAt: NOW },
		});
	});

	it("refuse a voice that is not a Server Voice, such as a Device Voice's name", async () => {
		const { cookie } = await signIn("device-voice@example.com");
		for (const value of [
			"Samantha",
			"speeedy:server/af_heart",
			"af_nope",
			null,
			7,
		]) {
			const refused = await push(cookie, {
				serverVoice: { value, changedAt: NOW },
			});
			expect(refused.status, String(value)).toBe(400);
		}
		const pulled = (await (
			await call("/api/sync/pull", { cookie })
		).json()) as {
			settings: Record<string, unknown>;
		};
		expect(pulled.settings).toEqual({});
	});
});

describe("a pull while another device writes (security review of 56, M1)", () => {
	/** A D1 binding that runs `meanwhile` right after the pull first reads the counter. */
	function writesAfterCounter(meanwhile: () => Promise<unknown>) {
		let ran = false;
		return new Proxy(env.DB, {
			get(db, key) {
				if (key !== "prepare") {
					const value = Reflect.get(db, key, db);
					return typeof value === "function" ? value.bind(db) : value;
				}
				return (sql: string) => {
					const statement = db.prepare(sql);
					if (ran || !sql.startsWith("SELECT generation, counter"))
						return statement;
					return {
						bind: (...values: unknown[]) => ({
							first: async () => {
								const row = await statement.bind(...values).first();
								ran = true;
								await meanwhile();
								return row;
							},
						}),
					};
				};
			},
		});
	}

	it("misses no document whose Position is saved in between", async () => {
		const { cookie } = await signIn("race@example.com");
		const text: Document = {
			version: 1,
			blocks: [{ kind: "paragraph", text: "Read elsewhere.", spans: [] }],
		};
		const record = {
			id: "doc-x",
			contentHash: await hashDocument(text),
			language: "en",
			title: "X",
			titleChangedAt: 0,
			languageOverride: null,
			languageOverrideChangedAt: 0,
			position: { block: 0, offset: 0 },
			progress: 0,
			positionChangedAt: 0,
		};
		const body = JSON.stringify(text);
		await call("/api/sync/announce", {
			method: "POST",
			cookie,
			headers: json,
			body: JSON.stringify({ document: record, byteSize: body.length }),
		});
		const put = await call("/api/sync/documents/doc-x", {
			method: "PUT",
			cookie,
			headers: json,
			body,
		});
		expect(put.status).toBe(200);

		const DB = writesAfterCounter(async () => {
			const saved = await call("/api/sync/push", {
				method: "POST",
				cookie,
				headers: json,
				body: JSON.stringify({
					documents: [
						{
							...record,
							position: { block: 0, offset: 4 },
							positionChangedAt: NOW,
						},
					],
				}),
			});
			expect(saved.status).toBe(200);
		});
		const pulled = (await (
			await call("/api/sync/pull", { cookie, bindings: { DB } })
		).json()) as { documents: { id: string }[]; hasMore: boolean };
		expect(pulled.documents.map((doc) => doc.id)).toEqual(["doc-x"]);
	});
});
