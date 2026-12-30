import { env } from "cloudflare:workers";
import {
	BACKUP_VERSION,
	type Document,
	hashDocument,
	parseBackup,
} from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { call, NOW, signIn, UNLIMITED, useSyncHarness } from "./sync-harness";

// A text's own speed in the account (ticket 143): the document record carries the Text Speed
// and when it changed, the later change wins, and a record from an app older than Text Speeds
// (no speed fields at all) leaves the stored speed as it is.

useSyncHarness();

const json = { "content-type": "application/json" };

const sampleDoc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

type Speed = { wpm?: unknown; wpmChangedAt?: unknown };

const record = async (text: string, speed: Speed = {}, id = "doc_1") => ({
	id,
	contentHash: await hashDocument(sampleDoc(text)),
	language: "en",
	title: "A text",
	titleChangedAt: NOW,
	languageOverride: null,
	languageOverrideChangedAt: 0,
	position: { block: 0, offset: 0 },
	progress: 0,
	positionChangedAt: NOW,
	...speed,
});

const announce = (cookie: string, document: unknown, text: string) =>
	call("/api/sync/announce", {
		method: "POST",
		cookie,
		bindings: UNLIMITED,
		headers: json,
		body: JSON.stringify({
			document,
			byteSize: new TextEncoder().encode(JSON.stringify(sampleDoc(text)))
				.byteLength,
		}),
	});

/** Announces and uploads one text, so its record is live in the account. */
async function addLive(cookie: string, text: string, speed: Speed = {}) {
	const document = await record(text, speed);
	expect((await announce(cookie, document, text)).status).toBe(200);
	const upload = await call(`/api/sync/documents/${document.id}`, {
		method: "PUT",
		cookie,
		headers: json,
		body: JSON.stringify(sampleDoc(text)),
	});
	expect(upload.status).toBe(200);
	return document;
}

const push = (cookie: string, documents: unknown[]) =>
	call("/api/sync/push", {
		method: "POST",
		cookie,
		// A dozen refused pushes in a row would otherwise meet the rate limit.
		bindings: UNLIMITED,
		headers: json,
		body: JSON.stringify({ documents }),
	});

async function pulled(cookie: string) {
	const answer = await call("/api/sync/pull", { cookie });
	expect(answer.status).toBe(200);
	const body = (await answer.json()) as {
		documents: Record<string, unknown>[];
	};
	return body.documents;
}

const speedOf = (doc: Record<string, unknown> | undefined) => ({
	wpm: doc?.wpm,
	wpmChangedAt: doc?.wpmChangedAt,
});

const TEXT = "A text read at its own speed.";

describe("a text's speed in the account", () => {
	it("arrives with the announce and comes back on a pull", async () => {
		const { cookie } = await signIn("speed-announce@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		expect(speedOf((await pulled(cookie))[0])).toEqual({
			wpm: 450,
			wpmChangedAt: NOW,
		});
	});

	it("is left out of a record whose speed never changed", async () => {
		const { cookie } = await signIn("speed-none@example.com");
		await addLive(cookie, TEXT);
		const [doc] = await pulled(cookie);
		expect(Object.keys(doc ?? {})).not.toContain("wpm");
		expect(Object.keys(doc ?? {})).not.toContain("wpmChangedAt");
	});

	it("keeps the later change, whichever arrives first", async () => {
		const { cookie } = await signIn("speed-later@example.com");
		await addLive(cookie, TEXT, { wpm: 300, wpmChangedAt: NOW });
		const later = await record(TEXT, { wpm: 450, wpmChangedAt: NOW + 2 });
		const earlier = await record(TEXT, { wpm: 600, wpmChangedAt: NOW + 1 });
		expect((await push(cookie, [later])).status).toBe(200);
		expect((await push(cookie, [earlier])).status).toBe(200);
		expect(speedOf((await pulled(cookie))[0])).toEqual({
			wpm: 450,
			wpmChangedAt: NOW + 2,
		});
	});

	it("takes a later clear over an earlier speed", async () => {
		const { cookie } = await signIn("speed-clear@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		const cleared = await record(TEXT, { wpm: null, wpmChangedAt: NOW + 5 });
		expect((await push(cookie, [cleared])).status).toBe(200);
		expect(speedOf((await pulled(cookie))[0])).toEqual({
			wpm: null,
			wpmChangedAt: NOW + 5,
		});
	});

	it("leaves the stored speed alone when an older app sends the record without it", async () => {
		const { cookie } = await signIn("speed-old-app@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		// An older app renames the text: its record has no speed fields at all.
		const older = {
			...(await record(TEXT)),
			title: "Renamed on the old app",
			titleChangedAt: NOW + 9,
		};
		expect((await push(cookie, [older])).status).toBe(200);
		const [doc] = await pulled(cookie);
		expect(doc?.title).toBe("Renamed on the old app");
		expect(speedOf(doc)).toEqual({ wpm: 450, wpmChangedAt: NOW });
	});

	it("goes into Download my data, which reads back as a backup of this version", async () => {
		const { cookie } = await signIn("speed-export@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		const exported = await call("/api/account/export", {
			cookie,
			protocol: null,
		});
		const text = await exported.text();
		expect(JSON.parse(text).version).toBe(BACKUP_VERSION);
		const parsed = parseBackup(text);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(speedOf(parsed.backup.documents[0] as never)).toEqual({
			wpm: 450,
			wpmChangedAt: NOW,
		});
	});

	it("is deleted with the rest of the record when Sync is turned off", async () => {
		const { cookie, accountId } = await signIn("speed-off@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		const off = await call("/api/sync/consent", {
			cookie,
			method: "POST",
			headers: json,
			body: JSON.stringify({ consent: "off" }),
		});
		expect(off.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_documents WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});
});

describe("another Account", () => {
	it("can neither read nor change a speed it does not own", async () => {
		const a = await signIn("speed-owner@example.com");
		const b = await signIn("speed-other@example.com");
		await addLive(a.cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		// B pushes a record under A's ID and text, with a later speed.
		const theirs = await record(TEXT, { wpm: 900, wpmChangedAt: NOW + 50 });
		expect((await push(b.cookie, [theirs])).status).toBe(200);
		expect(await pulled(b.cookie)).toEqual([]);
		expect(speedOf((await pulled(a.cookie))[0])).toEqual({
			wpm: 450,
			wpmChangedAt: NOW,
		});
	});
});

describe("a malformed speed", () => {
	const bad: Speed[] = [
		{ wpm: 450 },
		{ wpm: null },
		{ wpmChangedAt: NOW },
		{ wpm: 99, wpmChangedAt: NOW },
		{ wpm: 1601, wpmChangedAt: NOW },
		{ wpm: 300.5, wpmChangedAt: NOW },
		{ wpm: "450", wpmChangedAt: NOW },
		{ wpm: 450, wpmChangedAt: 0 },
		{ wpm: 450, wpmChangedAt: -1 },
		{ wpm: 450, wpmChangedAt: 1.5 },
		{ wpm: 450, wpmChangedAt: "now" },
		{ wpm: 450, wpmChangedAt: 9e15 },
	];

	it("is taken from a device whose clock runs fast, in an announce and a push", async () => {
		const { cookie } = await signIn("speed-fast-clock@example.com");
		// A phone 400 days fast: its times are ahead of the account's clock, and still times.
		const ahead = NOW + 400 * 86_400_000;
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: ahead });
		expect(speedOf((await pulled(cookie))[0])).toEqual({
			wpm: 450,
			wpmChangedAt: ahead,
		});
		const answer = await push(cookie, [
			{
				...(await record(TEXT)),
				title: "Renamed on the phone",
				titleChangedAt: ahead,
				wpm: 300,
				wpmChangedAt: ahead + 1,
			},
		]);
		expect(answer.status).toBe(200);
		const [doc] = await pulled(cookie);
		expect(doc?.title).toBe("Renamed on the phone");
		expect(speedOf(doc)).toEqual({ wpm: 300, wpmChangedAt: ahead + 1 });
	});

	it("is refused in a push, which changes nothing", async () => {
		const { cookie } = await signIn("speed-bad-push@example.com");
		await addLive(cookie, TEXT, { wpm: 450, wpmChangedAt: NOW });
		for (const speed of bad) {
			const answer = await push(
				cookie,
				[await record(TEXT)].map((doc) => ({
					...doc,
					...speed,
					title: "Should not land",
					titleChangedAt: NOW + 100,
				})),
			);
			expect(answer.status, JSON.stringify(speed)).toBe(400);
		}
		const [doc] = await pulled(cookie);
		expect(doc?.title).toBe("A text");
		expect(speedOf(doc)).toEqual({ wpm: 450, wpmChangedAt: NOW });
	});

	it("is refused in an announce, which stores nothing", async () => {
		const { cookie, accountId } = await signIn(
			"speed-bad-announce@example.com",
		);
		for (const speed of bad) {
			const answer = await announce(cookie, await record(TEXT, speed), TEXT);
			expect(answer.status, JSON.stringify(speed)).toBe(400);
		}
		expect(
			await env.DB.prepare("SELECT 1 FROM sync_documents WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});
});
