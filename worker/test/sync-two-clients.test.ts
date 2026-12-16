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
			return {
				generation,
				documents: [...documents.values()].map((held) => ({ ...held.meta })),
				...structuredClone(library),
			};
		},
		async applyWrites(writes) {
			for (const write of writes) apply(write);
		},
		async textOf(id) {
			const held = documents.get(id);
			return held ? JSON.stringify(held.text) : null;
		},
		async awaitingText() {
			return [...awaiting.values()].sort(
				(a, b) => b.positionChangedAt - a.positionChangedAt,
			);
		},
		async receive(record: SyncDocument, text: string) {
			const parsed = JSON.parse(text) as Document;
			if ((await hashDocument(parsed)) !== record.contentHash) return;
			awaiting.delete(record.id);
			documents.set(record.id, {
				meta: { ...record, deviceOnly: false, deviceOnlyChangedAt: 0 },
				text: parsed,
			});
		},
		newId: () => `${name}-again-${++ids}`,
		now: () => clock,
	};

	return {
		documents,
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
