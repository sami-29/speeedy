import { env } from "cloudflare:workers";
import { type Document, hashDocument, type Position } from "@speeedy/contracts";
import type {
	DeviceDocument,
	DeviceState,
	FirstSyncAnswer,
	LocalWrite,
	SyncDocument,
} from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import {
	downloadTexts,
	runSync,
	type SyncOutcome,
	type SyncPort,
} from "../../app/src/lib/sync/engine.ts";
import {
	browserFetch,
	call,
	NOW,
	signIn,
	UNLIMITED,
	useSyncHarness,
} from "./sync-harness";

// Two devices of one Account, each running the app's own Sync engine and transport
// (app/src/lib/sync) against the real Worker handlers with local D1 and R2. Each device's
// Library is in memory: the Library's own port is covered in app/test/library-port.test.ts.
// What this proves is the wire: what one device sends, the other gets back.

useSyncHarness();

const doc = (...paragraphs: string[]): Document => ({
	version: 1,
	blocks: paragraphs.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

type Held = { meta: DeviceDocument; text: Document };

/** One device: its Library, its cursor, and a Sync pass over the real Worker. */
function device(
	cookie: string,
	name: string,
	bindings: Record<string, unknown> = UNLIMITED,
	/** The Account signed in: with it, texts download after each pass, as in the app. */
	account?: string,
) {
	const documents = new Map<string, Held>();
	/** Listed by the account, with the text still to download (ticket 55). */
	const awaiting = new Map<string, SyncDocument>();
	/** Awaited, and the account no longer has the text either (ticket 56). */
	const gone = new Set<string>();
	const library: Omit<DeviceState, "generation" | "documents"> = {
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	};
	let cursor: string | null = null;
	let ids = 0;
	let clock = NOW;

	const apply = (write: LocalWrite) => {
		switch (write.kind) {
			case "add-document":
				awaiting.set(write.document.id, write.document);
				break;
			case "update-document": {
				const held = documents.get(write.document.id);
				if (held) held.meta = { ...held.meta, ...write.document };
				break;
			}
			case "rekey-document": {
				const listed = awaiting.get(write.from);
				if (listed && !awaiting.has(write.to)) {
					awaiting.delete(write.from);
					awaiting.set(write.to, { ...listed, id: write.to });
					if (gone.delete(write.from)) gone.add(write.to);
				}
				const held = documents.get(write.from);
				if (!held || documents.has(write.to)) break;
				documents.delete(write.from);
				documents.set(write.to, {
					...held,
					meta: { ...held.meta, id: write.to },
				});
				for (const session of library.sessions)
					if (session.documentId === write.from) session.documentId = write.to;
				break;
			}
			case "remove-document":
				documents.delete(write.id);
				awaiting.delete(write.id);
				gone.delete(write.id);
				break;
			case "set-device-only": {
				const held = documents.get(write.id);
				if (held)
					held.meta = {
						...held.meta,
						deviceOnly: true,
						deviceOnlyChangedAt: write.at,
					};
				break;
			}
			case "text-gone":
				if (!awaiting.has(write.id)) break;
				if (write.gone) gone.add(write.id);
				else gone.delete(write.id);
				break;
			case "drop-tombstone":
				library.tombstones = library.tombstones.filter(
					(each) => each.id !== write.id,
				);
				break;
			case "put-session":
				library.sessions = [
					...library.sessions.filter((each) => each.id !== write.session.id),
					write.session,
				];
				break;
			case "put-setting":
				library.settings = { ...library.settings, [write.key]: write.entry };
				break;
			case "put-goal-change":
				library.dailyGoalChanges.push(write.change);
				break;
			case "put-training-result":
				library.trainingResults.push(write.result);
				break;
		}
	};

	const port: SyncPort = {
		async readDevice(generation) {
			// The Library lists a document whose text is still on its way, as the app's does.
			const listed = [...awaiting.values()].map(
				(record): DeviceDocument => ({
					...record,
					deviceOnly: false,
					deviceOnlyChangedAt: 0,
					awaitingText: true,
					...(gone.has(record.id) ? { textGone: true as const } : {}),
				}),
			);
			return {
				generation,
				documents: [
					...[...documents.values()].map((held) => ({ ...held.meta })),
					...listed,
				],
				...structuredClone(library),
			};
		},
		async document(id) {
			return documents.get(id)?.meta ?? null;
		},
		async applyWrites(writes) {
			for (const write of writes) apply(write);
		},
		async textOf(id) {
			const held = documents.get(id);
			return held ? JSON.stringify(held.text) : null;
		},
		async awaitingText() {
			return [...awaiting.values()]
				.filter((record) => !gone.has(record.id))
				.sort((a, b) => b.positionChangedAt - a.positionChangedAt);
		},
		async receive(record: SyncDocument, text: string) {
			const parsed = JSON.parse(text) as Document;
			if ((await hashDocument(parsed)) !== record.contentHash) return "refused";
			awaiting.delete(record.id);
			documents.set(record.id, {
				meta: { ...record, deviceOnly: false, deviceOnlyChangedAt: 0 },
				text: parsed,
			});
			return "stored";
		},
		newId: () => `${name}-again-${++ids}`,
		now: () => clock,
	};

	return {
		port,
		documents,
		awaiting,
		gone,
		library,
		get cursor() {
			return cursor;
		},
		tick(ms = 1_000) {
			clock += ms;
			return clock;
		},
		async add(text: Document, title = "A title") {
			const id = `${name}-${++ids}`;
			documents.set(id, {
				text,
				meta: {
					id,
					contentHash: await hashDocument(text),
					language: "en",
					title,
					titleChangedAt: 0,
					languageOverride: null,
					languageOverrideChangedAt: 0,
					position: { block: 0, offset: 0 },
					progress: 0,
					positionChangedAt: 0,
					deviceOnly: false,
					deviceOnlyChangedAt: 0,
				},
			});
			return id;
		},
		read(id: string, position: Position, progress: number) {
			const held = documents.get(id);
			if (!held) throw new Error(`${name} has no ${id}`);
			held.meta = {
				...held.meta,
				position,
				progress,
				positionChangedAt: this.tick(),
			};
		},
		remove(id: string) {
			const held = documents.get(id);
			if (!held) throw new Error(`${name} has no ${id}`);
			documents.delete(id);
			library.tombstones.push({
				id,
				contentHash: held.meta.contentHash,
				deletedAt: this.tick(),
			});
		},
		session(documentId: string, id: string) {
			library.sessions.push({
				id,
				documentId,
				date: "2026-12-10",
				startedAt: this.tick(),
				activeMs: 60_000,
				wordsRead: 300,
				wpm: 300,
			});
		},
		async sync(
			firstSyncAnswer?: FirstSyncAnswer,
		): Promise<SyncOutcome & { downloaded?: number }> {
			// Ten Sync requests a minute per Account is the Worker's limit; these tests make
			// more, and are about what the requests carry.
			const fetcher = browserFetch(cookie, bindings);
			const outcome = await runSync({
				port,
				fetcher,
				cursor,
				firstSyncAnswer,
			});
			if (outcome.status !== "synced") return outcome;
			cursor = outcome.cursor;
			if (account === undefined) return outcome;
			const { downloaded } = await downloadTexts({ port, fetcher, account });
			return { ...outcome, downloaded };
		},
	};
}

/** The same Account signed in on two devices. */
async function twoDevices(email: string) {
	const laptop = await signIn(email);
	const phone = await signIn(email, { plus: false, consent: null });
	return {
		accountId: laptop.accountId,
		laptop: device(laptop.cookie, "laptop", UNLIMITED, laptop.accountId),
		phone: device(phone.cookie, "phone", UNLIMITED, phone.accountId),
	};
}

/** A limiter that lets `limit` requests through in the minute the test takes, then refuses. */
function perMinute(limit: number) {
	let used = 0;
	return { limit: async () => ({ success: ++used <= limit }) };
}

describe("the Worker's limits on a First sync", () => {
	it("takes a 30-document Library up in one pass", async () => {
		const { cookie } = await signIn("big-library@example.com");
		const laptop = device(cookie, "laptop", {
			SYNC_LIMITER: perMinute(10),
			SYNC_TEXT_LIMITER: perMinute(120),
		});
		for (let n = 0; n < 30; n++) await laptop.add(doc(`Book number ${n}.`));
		const outcome = await laptop.sync();
		expect(outcome).toMatchObject({ status: "synced", uploaded: 30 });
	});
});

describe("the Worker's limits on a long history (security review of 55, M4)", () => {
	it("pulls thousands of Sessions and sends a delete within one minute's limits", async () => {
		const { cookie, accountId } = await signIn("long-history@example.com");
		const laptop = device(cookie, "laptop");
		const id = await laptop.add(doc("Deleted after years of reading."));
		await laptop.sync();
		await env.DB.batch([
			env.DB.prepare(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
				 INSERT INTO sync_sessions (account_id, id, document_id, date, started_at, active_ms, words_read, wpm, finished, seq)
				 SELECT ?1, 'old-' || i, NULL, '2026-01-01', i, 1000, 5, 300, 0, 100 + i FROM n`,
			).bind(accountId),
			env.DB.prepare(
				"UPDATE sync_accounts SET counter = 5000 WHERE account_id = ?1",
			).bind(accountId),
		]);
		const bindings = {
			SYNC_LIMITER: perMinute(10),
			SYNC_TEXT_LIMITER: perMinute(120),
			SYNC_PULL_LIMITER: perMinute(60),
		};
		const phone = device(cookie, "phone", bindings);
		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect(phone.library.sessions).toHaveLength(2500);
		expect([...phone.awaiting.keys()]).toEqual([id]);
		// Every pass reads it all again, and still fits beside the others of that minute.
		for (let n = 0; n < 6; n++)
			expect(await phone.sync()).toMatchObject({ status: "synced" });
	});
});

describe("two devices of one Account, through the real Worker", () => {
	it("a document added on one device downloads on the other, text and all, without a question", async () => {
		const { laptop, phone } = await twoDevices("upload@example.com");
		const text = doc("A novel's first page.", "And its second paragraph.");
		const id = await laptop.add(text, "The novel");

		const up = await laptop.sync();
		expect(up).toMatchObject({ status: "synced", uploaded: 1, refused: 0 });

		// An empty phone: First sync downloads everything silently.
		const down = await phone.sync();
		expect(down).toMatchObject({ status: "synced", downloaded: 1 });
		expect([...phone.documents.keys()]).toEqual([id]);
		expect(phone.documents.get(id)?.text).toEqual(text);
		expect(phone.documents.get(id)?.meta.title).toBe("The novel");

		// Nothing more to do on either side.
		expect(await laptop.sync()).toMatchObject({ uploaded: 0, downloaded: 0 });
		expect(await phone.sync()).toMatchObject({ uploaded: 0, downloaded: 0 });
	});

	it("history and reading preferences made on one device reach the other (ticket 55)", async () => {
		const { laptop, phone } = await twoDevices("history@example.com");
		laptop.session(await laptop.add(doc("Read on the laptop.")), "s-laptop");
		laptop.library.settings = {
			wpm: { value: 420, changedAt: laptop.tick() },
			// Stays on the laptop: the theme is the device's own.
			theme: { value: "dark", changedAt: laptop.tick() },
		};
		laptop.library.dailyGoalChanges.push({
			id: "goal-1",
			minutes: 20,
			effectiveDate: "2026-12-10",
			changedAt: laptop.tick(),
		});
		laptop.library.trainingResults.push({
			id: "result-1",
			kind: "benchmark",
			completedAt: laptop.tick(),
			scores: { wpm: 410, comprehension: 0.8 },
		});
		expect(await laptop.sync()).toMatchObject({ status: "synced" });

		// The phone changes the speed later; both sides end with the later one.
		phone.tick(60_000);
		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect(phone.library.sessions.map((each) => each.id)).toEqual(["s-laptop"]);
		expect(phone.library.settings).toEqual({
			wpm: { value: 420, changedAt: expect.any(Number) },
		});
		expect(phone.library.dailyGoalChanges.map((each) => each.id)).toEqual([
			"goal-1",
		]);
		expect(phone.library.trainingResults.map((each) => each.id)).toEqual([
			"result-1",
		]);

		phone.library.settings = {
			wpm: { value: 500, changedAt: phone.tick(120_000) },
		};
		await phone.sync();
		await laptop.sync();
		expect(laptop.library.settings.wpm?.value).toBe(500);
	});

	it("Custom Themes made, edited and deleted on one device reach the other; the theme in use stays put (ticket 98)", async () => {
		const { laptop, phone } = await twoDevices("themes@example.com");
		const linen = {
			name: "Linen",
			family: "cozy",
			picks: { light: { paper: "#fef3dd" }, dark: {} },
		};
		laptop.library.settings = {
			"customTheme:linen": { value: linen, changedAt: laptop.tick() },
			"customTheme:sky": {
				value: { ...linen, name: "Sky" },
				changedAt: laptop.tick(),
			},
			// The device's own: which theme is in use, and light or dark.
			"speeedy.customThemes": { value: { activeId: "linen" }, changedAt: 1 },
			appearance: { value: "dark", changedAt: 1 },
		};
		expect(await laptop.sync()).toMatchObject({ status: "synced" });
		phone.tick(60_000);
		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect(Object.keys(phone.library.settings).sort()).toEqual([
			"customTheme:linen",
			"customTheme:sky",
		]);

		// The phone renames one and deletes the other; the laptop's later edit to the deleted
		// one, made offline, does not bring it back.
		phone.library.settings = {
			...phone.library.settings,
			"customTheme:linen": {
				value: { ...linen, name: "Linen 2" },
				changedAt: phone.tick(),
			},
			"customTheme:sky": { value: { deleted: true }, changedAt: phone.tick() },
		};
		laptop.library.settings = {
			...laptop.library.settings,
			"customTheme:sky": {
				value: { ...linen, name: "Sky", picks: { light: {}, dark: {} } },
				changedAt: laptop.tick(120_000),
			},
		};
		await phone.sync();
		await laptop.sync();
		await phone.sync();
		for (const each of [laptop, phone]) {
			expect(each.library.settings["customTheme:linen"]?.value).toEqual({
				...linen,
				name: "Linen 2",
			});
			expect(each.library.settings["customTheme:sky"]?.value).toEqual({
				deleted: true,
			});
		}
		expect(phone.library.settings).not.toHaveProperty("appearance");
	});

	it("a delete on one device removes the document from the other, and its Sessions stay", async () => {
		const { laptop, phone } = await twoDevices("delete@example.com");
		const id = await laptop.add(doc("Soon to be deleted."));
		await laptop.sync();
		await phone.sync();
		phone.session(id, "phone-session-1");
		await phone.sync();

		laptop.remove(id);
		expect(await laptop.sync()).toMatchObject({ status: "synced" });
		expect(laptop.library.tombstones).toEqual([]);

		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect(phone.documents.has(id)).toBe(false);
		expect(phone.library.sessions.map((each) => each.id)).toEqual([
			"phone-session-1",
		]);
		// The laptop has the phone's Session too: stats never shrink.
		await laptop.sync();
		expect(laptop.library.sessions.map((each) => each.id)).toEqual([
			"phone-session-1",
		]);
	});

	it("a Position read further on one device moves the other's, which can go back", async () => {
		const { laptop, phone } = await twoDevices("position@example.com");
		const id = await laptop.add(
			doc("First paragraph.", "Second paragraph.", "Third paragraph."),
		);
		await laptop.sync();
		await phone.sync();

		laptop.read(id, { block: 2, offset: 0 }, 0.66);
		await laptop.sync();

		phone.tick(10_000);
		const moved = await phone.sync();
		expect(moved).toMatchObject({ status: "synced" });
		expect(phone.documents.get(id)?.meta.position).toEqual({
			block: 2,
			offset: 0,
		});
		if (moved.status !== "synced") return;
		expect(moved.moved).toEqual([
			{
				id,
				from: { position: { block: 0, offset: 0 }, progress: 0 },
				to: { position: { block: 2, offset: 0 }, progress: 0.66 },
				// When the laptop saved it (ticket 144).
				at: laptop.documents.get(id)?.meta.positionChangedAt,
			},
		]);

		// "Go back": the phone reads from where it was, later, and that wins everywhere.
		phone.read(id, { block: 0, offset: 0 }, 0);
		expect(await phone.sync()).toMatchObject({ moved: [] });
		await laptop.sync();
		expect(laptop.documents.get(id)?.meta.position).toEqual({
			block: 0,
			offset: 0,
		});
	});

	it("First sync on a device that has its own documents asks, and 'keep' leaves them off the account", async () => {
		const { accountId, laptop, phone } = await twoDevices("mixed@example.com");
		await laptop.add(doc("On the account already."));
		await laptop.sync();

		const own = await phone.add(doc("Private to the phone."));
		phone.session(own, "private-session");
		expect(await phone.sync()).toEqual({ status: "question", documents: 1 });

		expect(await phone.sync("keep")).toMatchObject({
			status: "synced",
			uploaded: 0,
			downloaded: 1,
		});
		expect(phone.documents.get(own)?.meta.deviceOnly).toBe(true);
		const onServer = await env.DB.prepare(
			"SELECT (SELECT COUNT(*) FROM sync_documents WHERE account_id = ?1) AS docs, (SELECT COUNT(*) FROM sync_sessions WHERE account_id = ?1) AS sessions",
		)
			.bind(accountId)
			.first<{ docs: number; sessions: number }>();
		expect(onServer).toEqual({ docs: 1, sessions: 0 });

		await laptop.sync();
		expect(laptop.documents.size).toBe(1);
	});
});

describe("a text that never downloaded when the server copy is wiped (ticket 56)", () => {
	const answer = (cookie: string, consent: "on" | "off") =>
		call("/api/sync/consent", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ consent }),
		});

	it("is marked gone on the device that never had it, every pass succeeds, and it comes back once uploaded", async () => {
		const { cookie: laptopCookie, accountId } =
			await signIn("wiped@example.com");
		const phoneSignIn = await signIn("wiped@example.com", {
			plus: false,
			consent: null,
		});
		const laptop = device(laptopCookie, "laptop", UNLIMITED, accountId);
		// The phone lists the account's documents but has not downloaded their texts yet.
		const phone = device(phoneSignIn.cookie, "phone");
		const text = doc("Read on the laptop, listed on the phone.");
		const id = await laptop.add(text, "Listed only");
		expect(await laptop.sync()).toMatchObject({
			status: "synced",
			uploaded: 1,
		});
		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect([...phone.awaiting.keys()]).toEqual([id]);

		// Sync turned off and on again: the server copy is gone, texts included.
		expect((await answer(laptopCookie, "off")).status).toBe(200);
		expect((await answer(laptopCookie, "on")).status).toBe(200);

		const first = await phone.sync();
		expect(first).toMatchObject({ status: "synced", uploaded: 0 });
		expect(phone.gone.has(id)).toBe(true);
		// The next pass has nothing to do: no pass retries it forever.
		expect(await phone.sync()).toMatchObject({ status: "synced", writes: 0 });

		// The laptop, which has the text, runs its First sync and uploads it again.
		expect(await laptop.sync()).toMatchObject({
			status: "synced",
			uploaded: 1,
		});
		expect(await phone.sync()).toMatchObject({ status: "synced" });
		expect(phone.gone.has(id)).toBe(false);
		const downloaded = await downloadTexts({
			port: phone.port,
			fetcher: browserFetch(phoneSignIn.cookie, UNLIMITED),
			account: phoneSignIn.accountId,
		});
		expect(downloaded).toMatchObject({ downloaded: 1 });
		expect(phone.documents.get(id)?.text).toEqual(text);
	});
});
