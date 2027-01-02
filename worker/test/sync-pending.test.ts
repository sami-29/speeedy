import { env } from "cloudflare:workers";
import { type Document, hashDocument } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { MAX_PENDING_ANNOUNCES } from "../src/sync";
import { call, NOW, signIn, UNLIMITED, useSyncHarness } from "./sync-harness";

// Announced texts that never go live (security review of issue 110, M4). The text limiter
// allows 120 announces and uploads a minute, so what bounds the rows and bytes they cost is
// here: a cap on announces waiting for their text, a quota check before an upload's body is
// read, and no pending row left behind by an upload that could not go live.

useSyncHarness();

const LIBRARY_BYTES = 1_000_000_000;

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

async function announce(
	cookie: string,
	id: string,
	text: string,
	byteSize = 100,
) {
	return call("/api/sync/announce", {
		method: "POST",
		cookie,
		bindings: UNLIMITED,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			document: {
				id,
				contentHash: await hashDocument(doc(text)),
				language: "en",
				title: id,
				titleChangedAt: NOW,
				languageOverride: null,
				languageOverrideChangedAt: 0,
				position: { block: 0, offset: 0 },
				progress: 0,
				positionChangedAt: NOW,
			},
			byteSize,
		}),
	});
}

const upload = (cookie: string, id: string, body: string) =>
	call(`/api/sync/documents/${id}`, {
		method: "PUT",
		cookie,
		bindings: UNLIMITED,
		headers: { "content-type": "application/json" },
		body,
	});

const row = (accountId: string, id: string) =>
	env.DB.prepare(
		"SELECT status FROM sync_documents WHERE account_id = ?1 AND id = ?2",
	)
		.bind(accountId, id)
		.first<{ status: string }>();

const pendingCount = async (accountId: string) =>
	(
		await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM sync_documents WHERE account_id = ?1 AND status = 'pending'",
		)
			.bind(accountId)
			.first<{ n: number }>()
	)?.n ?? 0;

describe("announced texts that never go live (M4)", () => {
	it("refuses an upload before reading its body when the announced size no longer fits", async () => {
		const { cookie, accountId } = await signIn("pending-full@example.com");
		expect((await announce(cookie, "d1", "fits when announced")).status).toBe(
			200,
		);
		await env.DB.prepare(
			"UPDATE sync_accounts SET used_bytes = ?2 WHERE account_id = ?1",
		)
			.bind(accountId, LIBRARY_BYTES - 50)
			.run();
		// Not even JSON: had the body been read first, this would be invalid_document.
		const refused = await upload(cookie, "d1", "{ not read");
		expect(refused.status).toBe(413);
		expect(await refused.json()).toEqual({ error: "library_full" });
		// The announce is forgotten, so the same upload cannot be retried against it.
		expect(await row(accountId, "d1")).toBeNull();
		expect((await upload(cookie, "d1", "{ not read")).status).toBe(404);
	});

	it("forgets an announce whose upload could not go live", async () => {
		const { cookie, accountId } = await signIn("pending-twin@example.com");
		const text = "the same text twice";
		expect((await announce(cookie, "first", text)).status).toBe(200);
		expect((await announce(cookie, "second", text)).status).toBe(200);
		const body = JSON.stringify(doc(text));
		expect((await upload(cookie, "first", body)).status).toBe(200);
		// The text is live under "first": "second" cannot go live as well.
		expect((await upload(cookie, "second", body)).status).toBe(413);
		expect(await row(accountId, "second")).toBeNull();
		expect(await row(accountId, "first")).toEqual({ status: "live" });
		expect((await upload(cookie, "second", body)).status).toBe(404);
	});

	it(`keeps at most ${MAX_PENDING_ANNOUNCES} announces waiting for their text`, async () => {
		const { cookie, accountId } = await signIn("pending-cap@example.com");
		for (let n = 0; n < MAX_PENDING_ANNOUNCES; n++) {
			expect((await announce(cookie, `p${n}`, `text ${n}`)).status).toBe(200);
		}
		const over = await announce(cookie, "one-more", "one text too many");
		expect(over.status).toBe(429);
		expect(await over.json()).toEqual({ error: "too_many_pending" });
		expect(await pendingCount(accountId)).toBe(MAX_PENDING_ANNOUNCES);
		// Announcing one that already waits again is no new row.
		expect((await announce(cookie, "p0", "text 0")).status).toBe(200);
		// Uploading one makes room for the next.
		expect(
			(await upload(cookie, "p1", JSON.stringify(doc("text 1")))).status,
		).toBe(200);
		expect(
			(await announce(cookie, "one-more", "one text too many")).status,
		).toBe(200);
		// Full again. Announces left waiting for over an hour no longer count: the daily
		// sweep removes them, and they lock nobody out until then.
		expect((await announce(cookie, "later", "a later text")).status).toBe(429);
		await env.DB.prepare(
			"UPDATE sync_documents SET announced_at = ?2 WHERE account_id = ?1 AND status = 'pending'",
		)
			.bind(accountId, NOW - 2 * 60 * 60_000)
			.run();
		expect((await announce(cookie, "later", "a later text")).status).toBe(200);
	}, 60_000); // Over 100 requests in a row, which outlast the default on a busy machine.
});

describe("an upload that is not the text announced (R6)", () => {
	it("reads no more than the announced size, and forgets the announce", async () => {
		const { cookie, accountId } = await signIn("pending-big@example.com");
		const body = JSON.stringify(doc("a text longer than its announce said"));
		expect(
			(await announce(cookie, "d1", "a text longer than its announce said", 10))
				.status,
		).toBe(200);
		const put = await upload(cookie, "d1", body);
		expect(put.status).toBe(413);
		expect(await row(accountId, "d1")).toBeNull();
	});

	it("forgets the announce when the text fails its hash or does not parse", async () => {
		const { cookie, accountId } = await signIn("pending-bad@example.com");
		await announce(cookie, "d1", "the announced text", 1_000);
		const wrong = await upload(
			cookie,
			"d1",
			JSON.stringify(doc("another text")),
		);
		expect(wrong.status).toBe(400);
		expect(await row(accountId, "d1")).toBeNull();
		await announce(cookie, "d2", "the announced text", 1_000);
		expect((await upload(cookie, "d2", "{not json")).status).toBe(400);
		expect(await row(accountId, "d2")).toBeNull();
		expect(await pendingCount(accountId)).toBe(0);
	});
});
