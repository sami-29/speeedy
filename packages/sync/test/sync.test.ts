import { dailyGoalFor } from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	applyPush,
	type DeviceDocument,
	SYNCED_SETTINGS,
	type SyncDocument,
} from "../src/index.ts";
import {
	device,
	deviceDoc,
	docIn,
	NOW,
	run,
	type Synced,
	server,
	serverDoc,
	session,
	synced,
	writesOf,
} from "./fixtures.ts";

const read = (block: number, at: number, progress = block / 10) => ({
	position: { block, offset: 0 },
	progress,
	positionChangedAt: at,
});

describe("Positions and renames: the latest local change wins", () => {
	it("takes the account's Position, with its progress, when it was read later", () => {
		const result = synced({
			device: device({ documents: [deviceDoc("a", read(2, 2_000))] }),
			server: server({ documents: [serverDoc("a", read(7, 3_000, 0.9))] }),
		});
		expect(writesOf(result, "update-document")).toEqual([
			{
				kind: "update-document",
				document: serverDoc("a", read(7, 3_000, 0.9)),
			},
		]);
		expect(result.push.documents).toEqual([]);
		expect(docIn(result.device, "a")).toMatchObject(read(7, 3_000, 0.9));
	});

	it("sends this device's Position when it was read later, even offline long ago", () => {
		const result = synced({
			device: device({ documents: [deviceDoc("a", read(5, 4_000))] }),
			server: server({ documents: [serverDoc("a", read(1, 3_000))] }),
		});
		expect(result.push.documents).toEqual([serverDoc("a", read(5, 4_000))]);
		expect(result.push.uploads).toEqual([]);
		expect(writesOf(result, "update-document")).toEqual([]);
		expect(docIn(result.server, "a")).toMatchObject(read(5, 4_000));
	});

	it("keeps a rename from one device and a read from another", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("a", {
						title: "Renamed here",
						titleChangedAt: 4_000,
						...read(1, 1_000),
					}),
				],
			}),
			server: server({ documents: [serverDoc("a", read(8, 5_000))] }),
		});
		const merged = serverDoc("a", {
			title: "Renamed here",
			titleChangedAt: 4_000,
			...read(8, 5_000),
		});
		expect(docIn(result.device, "a")).toMatchObject(merged);
		expect(docIn(result.server, "a")).toEqual(merged);
		expect(result.push.documents).toEqual([merged]);
	});

	it("keeps the later rename whichever side made it", () => {
		const old = { title: "Old", titleChangedAt: 1_000 };
		const later = { title: "Later", titleChangedAt: 2_000 };
		for (const [mine, theirs] of [
			[old, later],
			[later, old],
		]) {
			const result = synced({
				device: device({ documents: [deviceDoc("a", mine)] }),
				server: server({ documents: [serverDoc("a", theirs)] }),
			});
			expect(docIn(result.device, "a")?.title).toBe("Later");
			expect(docIn(result.server, "a")?.title).toBe("Later");
		}
	});

	it("settles equal times the same way on every device", () => {
		const alpha = { title: "Alpha", titleChangedAt: 3_000 };
		const beta = { title: "Beta", titleChangedAt: 3_000 };
		const one = synced({
			device: device({ documents: [deviceDoc("a", alpha)] }),
			server: server({ documents: [serverDoc("a", beta)] }),
		});
		const other = synced({
			device: device({ documents: [deviceDoc("a", beta)] }),
			server: server({ documents: [serverDoc("a", alpha)] }),
		});
		expect(docIn(one.server, "a")?.title).toBe("Beta");
		expect(docIn(other.server, "a")?.title).toBe("Beta");
	});

	it("never lets a never-read copy beat a real read", () => {
		const result = synced({
			device: device({ documents: [deviceDoc("a")] }),
			server: server({ documents: [serverDoc("a", read(6, 1))] }),
		});
		expect(docIn(result.device, "a")).toMatchObject(read(6, 1));
	});
});

describe("Sessions only grow", () => {
	it("unions Sessions by ID in both directions", () => {
		const result = synced({
			device: device({ sessions: [session("mine")] }),
			server: server({ sessions: [session("theirs")] }),
		});
		expect(result.push.sessions).toEqual([session("mine")]);
		expect(writesOf(result, "put-session")).toEqual([
			{ kind: "put-session", session: session("theirs") },
		]);
		expect(result.server.sessions.map((each) => each.id).sort()).toEqual([
			"mine",
			"theirs",
		]);
	});

	it("replaces a Session with a re-sent copy that shows more active time", () => {
		const longer = session("s", { activeMs: 90_000, wordsRead: 300 });
		const result = synced({
			device: device({ sessions: [longer] }),
			server: server({ sessions: [session("s")] }),
		});
		expect(result.push.sessions).toEqual([longer]);
		expect(result.server.sessions).toEqual([longer]);
	});

	it("never replaces a Session with a copy that shows less", () => {
		const shorter = session("s", { activeMs: 30_000 });
		const result = synced({
			device: device({ sessions: [shorter] }),
			server: server({ sessions: [session("s")] }),
		});
		expect(result.push.sessions).toEqual([]);
		expect(result.server.sessions).toEqual([session("s")]);
		expect(writesOf(result, "put-session")).toEqual([
			{ kind: "put-session", session: session("s") },
		]);
	});

	it("keeps the server's longer copy whatever a device pushes", () => {
		const push = {
			documents: [],
			uploads: [],
			tombstones: [],
			sessions: [session("s", { activeMs: 1 })],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
		};
		const after = applyPush(server({ sessions: [session("s")] }), push);
		expect(after.server.sessions).toEqual([session("s")]);
	});
});

describe("Training results and Daily Goal changes are insert-once", () => {
	const result = (id: string, score: number) => ({
		id,
		kind: "benchmark",
		completedAt: 1_000,
		scores: { wpm: score },
	});

	it("adds each side's new results to the other", () => {
		const outcome = synced({
			device: device({ trainingResults: [result("mine", 300)] }),
			server: server({ trainingResults: [result("theirs", 250)] }),
		});
		expect(outcome.push.trainingResults).toEqual([result("mine", 300)]);
		expect(writesOf(outcome, "put-training-result")).toEqual([
			{ kind: "put-training-result", result: result("theirs", 250) },
		]);
	});

	it("never replaces a record the account already holds", () => {
		const outcome = synced({
			device: device({ trainingResults: [result("r", 999)] }),
			server: server({ trainingResults: [result("r", 250)] }),
		});
		expect(outcome.push.trainingResults).toEqual([]);
		expect(outcome.server.trainingResults).toEqual([result("r", 250)]);
		expect(outcome.device.trainingResults).toEqual([result("r", 250)]);
	});

	it("keeps every goal change with its effective date, so the past is never rewritten", () => {
		const october = {
			id: "g-oct",
			minutes: 20,
			effectiveDate: "2026-10-01",
			changedAt: 1_000,
		};
		const november = {
			id: "g-nov",
			minutes: 30,
			effectiveDate: "2026-11-01",
			changedAt: 2_000,
		};
		const outcome = synced({
			device: device({ dailyGoalChanges: [october] }),
			server: server({ dailyGoalChanges: [november] }),
		});
		for (const state of [outcome.device, outcome.server]) {
			expect(state.dailyGoalChanges).toHaveLength(2);
			expect(dailyGoalFor(state.dailyGoalChanges, "2026-10-15")).toBe(20);
			expect(dailyGoalFor(state.dailyGoalChanges, "2026-11-02")).toBe(30);
		}
	});
});

describe("settings merge one at a time", () => {
	const syncedSettings = ["wpm", "chunkSize"];

	it("keeps a WPM change from the phone and a chunk change from the laptop", () => {
		const result = synced({
			syncedSettings,
			device: device({
				settings: {
					wpm: { value: 300, changedAt: 2_000 },
					chunkSize: { value: 1, changedAt: 1_000 },
				},
			}),
			server: server({
				settings: {
					wpm: { value: 250, changedAt: 1_000 },
					chunkSize: { value: 3, changedAt: 3_000 },
				},
			}),
		});
		const merged = {
			wpm: { value: 300, changedAt: 2_000 },
			chunkSize: { value: 3, changedAt: 3_000 },
		};
		expect(result.device.settings).toEqual(merged);
		expect(result.server.settings).toEqual(merged);
		expect(result.push.settings).toEqual({ wpm: merged.wpm });
		expect(writesOf(result, "put-setting")).toEqual([
			{ kind: "put-setting", key: "chunkSize", entry: merged.chunkSize },
		]);
	});

	it("settles equal change times the same way on both sides", () => {
		const low = { wpm: { value: 250, changedAt: 1_000 } };
		const high = { wpm: { value: 400, changedAt: 1_000 } };
		for (const [mine, theirs] of [
			[low, high],
			[high, low],
		]) {
			const result = synced({
				syncedSettings,
				device: device({ settings: mine }),
				server: server({ settings: theirs }),
			});
			expect(result.server.settings.wpm?.value).toBe(400);
		}
	});

	it("keeps device-only settings on the device and ignores keys that don't sync", () => {
		const result = synced({
			syncedSettings,
			device: device({ settings: { theme: { value: "dark", changedAt: 9 } } }),
			server: server({
				settings: { textSize: { value: 22, changedAt: 9 } },
			}),
		});
		expect(result.push.settings).toEqual({});
		expect(result.device.settings).toEqual({
			theme: { value: "dark", changedAt: 9 },
		});
		expect(writesOf(result, "put-setting")).toEqual([]);
	});

	it("syncs the Library line setting by default", () => {
		expect(SYNCED_SETTINGS).toContain("libraryLineHidden");
		const result = synced({
			device: device({
				settings: { libraryLineHidden: { value: true, changedAt: 5 } },
			}),
			server: server(),
		});
		expect(result.push.settings).toEqual({
			libraryLineHidden: { value: true, changedAt: 5 },
		});
	});
});

describe("tombstones beat live records", () => {
	it("removes a document deleted elsewhere, even one renamed here later, and keeps its Sessions", () => {
		const read = session("s", { documentId: "a" });
		const result = synced({
			device: device({
				documents: [deviceDoc("a", { title: "Late", titleChangedAt: 9_000 })],
				sessions: [read],
			}),
			server: server({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 5_000 }],
			}),
		});
		expect(writesOf(result, "remove-document")).toEqual([
			{ kind: "remove-document", id: "a" },
		]);
		expect(result.push.documents).toEqual([]);
		expect(result.device.documents).toEqual([]);
		expect(result.device.sessions).toEqual([read]);
		expect(result.push.sessions).toEqual([read]);
	});

	it("pushes a delete made here over a later change on the server, then drops it", () => {
		const result = synced({
			device: device({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 2_000 }],
			}),
			server: server({
				documents: [serverDoc("a", { title: "Late", titleChangedAt: 9_000 })],
			}),
		});
		expect(result.push.tombstones).toEqual([
			{ id: "a", contentHash: "hash-a", deletedAt: 2_000 },
		]);
		expect(result.server.documents).toEqual([]);
		expect(writesOf(result, "add-document")).toEqual([]);
		expect(writesOf(result, "drop-tombstone")).toEqual([
			{ kind: "drop-tombstone", id: "a" },
		]);
	});

	it("tells the server nothing about a delete of a document it never had", () => {
		const result = synced({
			device: device({
				tombstones: [
					{ id: "never", contentHash: "private-hash", deletedAt: 2_000 },
				],
			}),
			server: server(),
		});
		expect(result.push.tombstones).toEqual([]);
		expect(JSON.stringify(result.push)).not.toContain("private-hash");
		expect(writesOf(result, "drop-tombstone")).toEqual([
			{ kind: "drop-tombstone", id: "never" },
		]);
	});

	it("ignores a pushed document whose ID has a tombstone", () => {
		const after = applyPush(
			server({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 5_000 }],
			}),
			{
				documents: [serverDoc("a", { title: "Back", titleChangedAt: 9_000 })],
				uploads: ["a"],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
			},
		);
		expect(after.server.documents).toEqual([]);
	});
});

describe("Keep on this device only", () => {
	const flipped = (at: number, on = true): DeviceDocument =>
		deviceDoc("a", { deviceOnly: on, deviceOnlyChangedAt: at });

	it("acts as a delete elsewhere for a synced document and keeps it here", () => {
		const result = synced({
			device: device({
				documents: [flipped(4_000)],
				sessions: [session("after", { documentId: "a" })],
			}),
			server: server({ documents: [serverDoc("a")] }),
		});
		expect(result.push.tombstones).toEqual([
			{ id: "a", contentHash: "hash-a", deletedAt: 4_000 },
		]);
		expect(result.push.documents).toEqual([]);
		expect(result.push.sessions).toEqual([]);
		expect(result.server.documents).toEqual([]);
		expect(result.device.documents).toEqual([flipped(4_000)]);
		expect(writesOf(result, "remove-document")).toEqual([]);
	});

	it("then removes the document from the other devices", () => {
		const after = synced({
			device: device({ documents: [deviceDoc("a")] }),
			server: server({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 4_000 }],
			}),
		});
		expect(writesOf(after, "remove-document")).toEqual([
			{ kind: "remove-document", id: "a" },
		]);
	});

	it("sends nothing at all about a device-only document the account never had", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("secret", {
						deviceOnly: true,
						title: "Medical letter",
						contentHash: "secret-hash",
					}),
				],
				sessions: [session("s", { documentId: "secret" })],
			}),
			server: server(),
		});
		const sent = JSON.stringify(result.push);
		expect(sent).not.toContain("secret");
		expect(sent).not.toContain("Medical letter");
		expect(result.push.sessions).toEqual([]);
		expect(result.device.sessions).toEqual([
			session("s", { documentId: "secret" }),
		]);
	});

	it("uploads a document as new when it is turned off after the delete elsewhere", () => {
		const onServer = session("old", { documentId: "a" });
		const notYet = session("new", { documentId: "a", startedAt: 7_000 });
		const result = synced({
			newId: () => "fresh",
			device: device({
				documents: [flipped(6_000, false)],
				sessions: [onServer, notYet],
			}),
			server: server({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 4_000 }],
				sessions: [onServer],
			}),
		});
		expect(writesOf(result, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "a", to: "fresh" },
		]);
		expect(result.push.uploads).toEqual(["fresh"]);
		expect(result.push.documents.map((each) => each.id)).toEqual(["fresh"]);
		expect(result.push.sessions).toEqual([{ ...notYet, documentId: "fresh" }]);
		expect(
			result.device.sessions.find((each) => each.id === "old")?.documentId,
		).toBe("a");
		expect(result.server.tombstones.map((each) => each.id)).toEqual(["a"]);
	});

	it("merges by hash instead when the account holds the text under another ID", () => {
		const result = synced({
			device: device({ documents: [flipped(6_000, false)] }),
			server: server({
				documents: [serverDoc("b", { contentHash: "hash-a" })],
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 4_000 }],
			}),
		});
		expect(writesOf(result, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "a", to: "b" },
		]);
		expect(result.push.uploads).toEqual([]);
	});

	it("lets the delete win when it was turned off before the delete", () => {
		const result = synced({
			device: device({ documents: [flipped(3_000, false)] }),
			server: server({
				tombstones: [{ id: "a", contentHash: "hash-a", deletedAt: 4_000 }],
			}),
		});
		expect(writesOf(result, "remove-document")).toEqual([
			{ kind: "remove-document", id: "a" },
		]);
		expect(result.push.uploads).toEqual([]);
	});

	it("never downloads the account's copy of a text kept device-only here", () => {
		const result = synced({
			device: device({
				documents: [deviceDoc("x", { contentHash: "h", deviceOnly: true })],
			}),
			server: server({ documents: [serverDoc("y", { contentHash: "h" })] }),
		});
		expect(writesOf(result, "add-document")).toEqual([]);
		expect(result.push.tombstones).toEqual([]);
		expect(result.server.documents).toEqual([
			serverDoc("y", { contentHash: "h" }),
		]);
	});
});

describe("same-hash documents merge", () => {
	const mine = deviceDoc("a", { contentHash: "h", ...read(4, 7_000) });
	const theirs = serverDoc("b", {
		contentHash: "h",
		title: "Their title",
		titleChangedAt: 2_000,
		...read(1, 3_000),
	});

	it("moves this copy to the account's ID, keeps the later Position and moves its Sessions", () => {
		const s = session("s", { documentId: "a" });
		const result = synced({
			device: device({ documents: [mine], sessions: [s] }),
			server: server({ documents: [theirs] }),
		});
		expect(result.writes[0]).toEqual({
			kind: "rekey-document",
			from: "a",
			to: "b",
		});
		const merged: SyncDocument = {
			...theirs,
			...read(4, 7_000),
		};
		expect(result.device.documents.map((each) => each.id)).toEqual(["b"]);
		expect(docIn(result.device, "b")).toMatchObject(merged);
		expect(result.push.documents).toEqual([merged]);
		expect(result.push.uploads).toEqual([]);
		expect(result.push.sessions).toEqual([{ ...s, documentId: "b" }]);
		expect(result.device.sessions).toEqual([{ ...s, documentId: "b" }]);
	});

	it("takes the account's Position when it is the later one", () => {
		const result = synced({
			device: device({
				documents: [{ ...mine, ...read(4, 1_000) }],
			}),
			server: server({ documents: [theirs] }),
		});
		expect(docIn(result.device, "b")).toMatchObject(read(1, 3_000));
	});

	it("is refused by the server when a new document's text is already in the account", () => {
		const after = applyPush(server({ documents: [theirs] }), {
			documents: [serverDoc("a", { contentHash: "h" })],
			uploads: ["a"],
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
		});
		expect(after.refused).toEqual([{ id: "a", existingId: "b" }]);
		expect(after.server.documents).toEqual([theirs]);
	});
});

describe("First sync", () => {
	it("uploads everything not device-only to an empty account, with no question", () => {
		const result = synced({
			device: device({
				generation: null,
				documents: [deviceDoc("a"), deviceDoc("b", { deviceOnly: true })],
				sessions: [session("s", { documentId: "a" })],
			}),
			server: server(),
		});
		expect(result.generation).toBe("g1");
		expect(result.push.uploads).toEqual(["a"]);
		expect(result.push.documents.map((each) => each.id)).toEqual(["a"]);
		expect(result.push.sessions).toEqual([session("s", { documentId: "a" })]);
	});

	it("asks even of an empty account when this device last synced with another Account", () => {
		const other = {
			device: device({
				generation: null,
				documents: [deviceDoc("a"), deviceDoc("b", { deviceOnly: true })],
			}),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		};
		expect(run(other)).toEqual({ status: "question", documents: 1 });
		const kept = synced({ ...other, firstSyncAnswer: "keep" });
		expect(kept.push.uploads).toEqual([]);
		expect(writesOf(kept, "set-device-only")).toEqual([]);
		expect(writesOf(kept, "hold-document")).toEqual([
			{ kind: "hold-document", id: "a", account: "acct-a" },
		]);
	});

	it("keeps another Account's reading records on the device when the reader picks Keep", () => {
		const goal = {
			id: "goal",
			minutes: 20,
			effectiveDate: "2026-11-01",
			changedAt: 10,
		};
		const result = {
			id: "drill",
			kind: "flash",
			completedAt: 20,
			scores: { wpm: 300 },
		};
		const kept = synced({
			device: device({
				generation: null,
				documents: [deviceDoc("a")],
				sessions: [session("loose"), session("read-a", { documentId: "a" })],
				dailyGoalChanges: [goal],
				trainingResults: [result],
			}),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
			firstSyncAnswer: "keep",
		});
		expect(kept.push.sessions).toEqual([]);
		expect(kept.push.dailyGoalChanges).toEqual([]);
		expect(kept.push.trainingResults).toEqual([]);
		// Marked, so the next pass, no longer a First sync, does not send them either.
		const next = synced({
			device: { ...kept.device, generation: kept.generation },
			server: kept.server,
			account: "acct-b",
		});
		expect(next.push.sessions).toEqual([]);
		expect(next.push.dailyGoalChanges).toEqual([]);
		expect(next.push.trainingResults).toEqual([]);
	});

	it("still sends this Account's own new reading records after a Keep", () => {
		const kept = synced({
			device: device({ generation: null, documents: [deviceDoc("a")] }),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
			firstSyncAnswer: "keep",
		});
		const later = synced({
			device: {
				...kept.device,
				generation: kept.generation,
				sessions: [...kept.device.sessions, session("mine")],
			},
			server: kept.server,
			account: "acct-b",
		});
		expect(later.push.sessions).toEqual([session("mine")]);
	});

	it("downloads everything silently to an empty device, newest Position first", () => {
		const result = synced({
			device: device({ generation: null }),
			server: server({
				documents: [
					serverDoc("old", read(1, 1_000)),
					serverDoc("new", read(1, 5_000)),
				],
				sessions: [session("s", { documentId: "old" })],
				settings: { libraryLineHidden: { value: true, changedAt: 3 } },
			}),
		});
		expect(
			writesOf(result, "add-document")
				.map((each) => each.document.id)
				.sort(),
		).toEqual(["new", "old"]);
		expect(result.downloads).toEqual(["new", "old"]);
		expect(result.device.sessions).toEqual([
			session("s", { documentId: "old" }),
		]);
		expect(result.device.settings).toEqual({
			libraryLineHidden: { value: true, changedAt: 3 },
		});
		expect(result.push.documents).toEqual([]);
	});

	const mixed = () => ({
		device: device({
			generation: null,
			documents: [
				deviceDoc("match", { contentHash: "shared" }),
				deviceDoc("one"),
				deviceDoc("two"),
				deviceDoc("private", { deviceOnly: true }),
			],
			sessions: [
				session("s-one", { documentId: "one" }),
				session("s-match", { documentId: "match" }),
			],
		}),
		server: server({
			documents: [serverDoc("acct", { contentHash: "shared" })],
		}),
	});

	it("asks one question when both sides have documents, counting those the account lacks", () => {
		expect(run(mixed())).toEqual({ status: "question", documents: 2 });
	});

	it("adds them to the account on Add", () => {
		const result = synced({ ...mixed(), firstSyncAnswer: "add" });
		expect(result.push.uploads.sort()).toEqual(["one", "two"]);
		expect(writesOf(result, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "match", to: "acct" },
		]);
	});

	it("marks them device-only on Keep, keeps their Sessions here, and still merges the match", () => {
		const result = synced({ ...mixed(), firstSyncAnswer: "keep" });
		expect(writesOf(result, "set-device-only")).toEqual([
			{ kind: "set-device-only", id: "one", at: NOW },
			{ kind: "set-device-only", id: "two", at: NOW },
		]);
		expect(writesOf(result, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "match", to: "acct" },
		]);
		expect(result.push.uploads).toEqual([]);
		expect(result.push.sessions).toEqual([
			session("s-match", { documentId: "acct" }),
		]);
		const sent = JSON.stringify(result.push);
		expect(sent).not.toContain("hash-one");
		expect(sent).not.toContain("hash-two");
	});

	it("doesn't ask when every document here is already in the account", () => {
		const result = run({
			device: device({
				generation: null,
				documents: [deviceDoc("match", { contentHash: "shared" })],
			}),
			server: server({
				documents: [serverDoc("acct", { contentHash: "shared" })],
			}),
		});
		expect(result.status).toBe("synced");
	});

	it("runs again when the generation changes, and never within one generation", () => {
		const local = [deviceDoc("a")];
		const account = [serverDoc("b")];
		expect(
			run({
				device: device({ generation: "g1", documents: local }),
				server: server({ generation: "g2", documents: account }),
			}),
		).toEqual({ status: "question", documents: 1 });
		const same = synced({
			device: device({ generation: "g2", documents: local }),
			server: server({ generation: "g2", documents: account }),
		});
		expect(same.push.uploads).toEqual(["a"]);
	});

	it("uploads into a wiped server copy under the documents' own IDs", () => {
		const result = synced({
			device: device({
				generation: "g1",
				documents: [deviceDoc("a", read(3, 2_000))],
			}),
			server: server({ generation: "g2" }),
		});
		expect(result.generation).toBe("g2");
		expect(result.device.generation).toBe("g2");
		expect(result.push.uploads).toEqual(["a"]);
		expect(docIn(result.server, "a")).toMatchObject(read(3, 2_000));
	});
});

describe("what leaves the device", () => {
	it("is only the synced fields of a document, never its source URL", () => {
		const withLocalFields = {
			...deviceDoc("a"),
			sourceUrl: "https://private.example/page",
			createdAt: 1,
			sync: { pending: true, remoteId: null },
		};
		const result = synced({
			device: device({ documents: [withLocalFields] }),
			server: server(),
		});
		const sent = JSON.stringify(result.push);
		expect(sent).not.toContain("private.example");
		expect(Object.keys(result.push.documents[0] ?? {}).sort()).toEqual(
			Object.keys(serverDoc("a")).sort(),
		);
	});

	it("is nothing on a second sync with no changes", () => {
		const first = synced({
			device: device({
				generation: null,
				documents: [deviceDoc("a"), deviceDoc("p", { deviceOnly: true })],
				sessions: [session("s", { documentId: "p" })],
				tombstones: [{ id: "gone", contentHash: "x", deletedAt: 1 }],
			}),
			server: server({ documents: [serverDoc("b", read(2, 9))] }),
			firstSyncAnswer: "add",
		});
		const second = synced({ device: first.device, server: first.server });
		expect(second.writes).toEqual([]);
		expect(second.push).toEqual({
			documents: [],
			uploads: [],
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
		});
	});
});

describe("document IDs stay unique on the device", () => {
	const ids = (state: { documents: readonly SyncDocument[] }) =>
		state.documents.map((doc) => doc.id).sort();

	it("keeps a second local copy of the account's text where it is, untouched and unsent", () => {
		// The copy with the account's ID merges; the other has nowhere to go without two
		// records sharing one ID, so it stays as it is, and so do its Sessions.
		const result = synced({
			device: device({
				documents: [
					deviceDoc("a", { contentHash: "h", ...read(5, 9_000) }),
					deviceDoc("s", { contentHash: "h" }),
				],
				sessions: [session("sa", { documentId: "a" })],
			}),
			server: server({ documents: [serverDoc("s", { contentHash: "h" })] }),
		});
		expect(ids(result.device)).toEqual(["a", "s"]);
		expect(docIn(result.device, "a")).toEqual(
			deviceDoc("a", { contentHash: "h", ...read(5, 9_000) }),
		);
		expect(result.push.documents).toEqual([]);
		expect(result.push.uploads).toEqual([]);
		expect(result.push.sessions).toEqual([]);
		const again = synced({ device: result.device, server: result.server });
		expect(again.writes).toEqual([]);
		expect(again.push.documents).toEqual([]);
	});

	it("uploads one of two local copies of a new text, the one with the lower ID", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("z", { contentHash: "h" }),
					deviceDoc("m", { contentHash: "h" }),
				],
			}),
			server: server(),
		});
		expect(result.push.uploads).toEqual(["m"]);
		expect(ids(result.device)).toEqual(["m", "z"]);
		expect(ids(result.server)).toEqual(["m"]);
	});

	it("moves a local document off an ID the account holds with another text, and downloads that one", () => {
		const result = synced({
			device: device({
				documents: [deviceDoc("a", { contentHash: "mine", title: "Mine" })],
			}),
			server: server({
				documents: [serverDoc("a", { contentHash: "theirs", title: "Theirs" })],
			}),
		});
		expect(writesOf(result, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "a", to: "new-1" },
		]);
		expect(result.push.uploads).toEqual(["new-1"]);
		expect(result.downloads).toEqual(["a"]);
		expect(
			result.device.documents.map((doc) => [doc.id, doc.title]).sort(),
		).toEqual([
			["a", "Theirs"],
			["new-1", "Mine"],
		]);
		expect(docIn(result.server, "a")?.title).toBe("Theirs");
	});
});

describe("a Session recorded while its document was device-only", () => {
	const marked = session("p", { documentId: "x", localOnly: true });

	it("stays on the device after the document is shared again", () => {
		const result = synced({
			device: device({
				documents: [deviceDoc("x", { deviceOnlyChangedAt: 20 })],
				sessions: [marked],
			}),
			server: server(),
		});
		expect(result.push.uploads).toEqual(["x"]);
		expect(result.push.sessions).toEqual([]);
		expect(result.device.sessions).toEqual([marked]);
	});

	it("stays on the device after the document is deleted", () => {
		const result = synced({
			device: device({
				tombstones: [{ id: "x", contentHash: "hash-x", deletedAt: 30 }],
				sessions: [marked],
			}),
			server: server({ documents: [serverDoc("x")] }),
		});
		expect(result.push.tombstones.map((each) => each.id)).toEqual(["x"]);
		expect(result.push.sessions).toEqual([]);
	});

	it("follows its document to a new ID here, keeping its mark, and still stays here", () => {
		const result = synced({
			device: device({
				documents: [deviceDoc("x", { contentHash: "h" })],
				sessions: [marked],
			}),
			server: server({
				documents: [serverDoc("t", { contentHash: "h" })],
				// Even an account that somehow holds a copy does not overwrite the mark.
				sessions: [session("p", { documentId: "t", activeMs: 999_999 })],
			}),
		});
		expect(result.device.sessions).toEqual([{ ...marked, documentId: "t" }]);
		expect(result.push.sessions).toEqual([]);
	});
});

describe("another Account's records on a shared device (security review of issue 110)", () => {
	// Reader A synced this device; reader B signs in. Nothing of A's goes up to B unless B
	// answers "add", Keep deletes nothing anywhere, and what was held for A is A's again
	// when A signs back in.
	const asB = { account: "acct-b", otherAccount: "acct-a" } as const;
	const goal = {
		id: "goal-a",
		minutes: 20,
		effectiveDate: "2026-11-01",
		changedAt: 10,
	};
	const drill = {
		id: "drill-a",
		kind: "flash",
		completedAt: 20,
		scores: { wpm: 300 },
	};
	const nothingSent = (result: Synced) => {
		expect(result.push).toEqual({
			documents: [],
			uploads: [],
			tombstones: [],
			sessions: [],
			settings: {},
			dailyGoalChanges: [],
			trainingResults: [],
		});
	};

	it("sends none of A's records when A left no documents, so nothing was asked (H1)", () => {
		const result = synced({
			device: device({
				generation: null,
				sessions: [session("loose-a")],
				dailyGoalChanges: [goal],
				trainingResults: [drill],
			}),
			server: server({ documents: [serverDoc("b-doc")] }),
			...asB,
		});
		nothingSent(result);
		expect(result.device.sessions).toEqual([
			session("loose-a", { keptFor: "acct-a" }),
		]);
		expect(result.device.dailyGoalChanges).toEqual([
			{ ...goal, keptFor: "acct-a" },
		]);
		expect(result.device.trainingResults).toEqual([
			{ ...drill, keptFor: "acct-a" },
		]);
		// Marked, so B's next pass, no longer a First sync, does not send them either.
		const next = synced({
			device: result.device,
			server: result.server,
			account: "acct-b",
		});
		nothingSent(next);
	});

	it("sends none of A's records when every document here is device-only (H1)", () => {
		const result = synced({
			device: device({
				generation: null,
				documents: [deviceDoc("private-a", { deviceOnly: true })],
				sessions: [
					session("on-private", { documentId: "private-a", localOnly: true }),
					session("loose-a"),
				],
				dailyGoalChanges: [goal],
			}),
			server: server(),
			...asB,
		});
		nothingSent(result);
	});

	it("sends neither A's Position nor A's Sessions on a sample text B's account also holds (H1, M1)", () => {
		const result = synced({
			device: device({
				generation: null,
				documents: [
					deviceDoc("sample-a", {
						contentHash: "sample",
						title: "A's title",
						titleChangedAt: 9_000,
						...read(7, 9_000),
					}),
				],
				sessions: [session("read-sample", { documentId: "sample-a" })],
			}),
			server: server({
				documents: [
					serverDoc("sample-b", { contentHash: "sample", ...read(1, 1_000) }),
				],
			}),
			...asB,
		});
		nothingSent(result);
		// The device takes B's copy as it is.
		expect(docIn(result.device, "sample-b")).toMatchObject({
			title: "Title sample-b",
			...read(1, 1_000),
		});
		// L2: the held Session follows its document to its new ID.
		expect(result.device.sessions).toEqual([
			session("read-sample", { documentId: "sample-b", keptFor: "acct-a" }),
		]);
	});

	it("pushes nothing of a text both hold when B answers Keep (M1)", () => {
		const result = synced({
			device: device({
				generation: null,
				documents: [
					deviceDoc("twin-a", { contentHash: "twin", ...read(5, 8_000) }),
					deviceDoc("same", read(4, 8_000)),
					deviceDoc("only-a"),
				],
			}),
			server: server({
				documents: [
					serverDoc("twin-b", { contentHash: "twin", ...read(1, 1_000) }),
					serverDoc("same", read(2, 1_000)),
				],
			}),
			...asB,
			firstSyncAnswer: "keep",
		});
		nothingSent(result);
		expect(docIn(result.device, "twin-b")).toMatchObject(read(1, 1_000));
		expect(docIn(result.device, "same")).toMatchObject(read(2, 1_000));
	});

	it("still sends A's records when B answers Add", () => {
		const result = synced({
			device: device({
				generation: null,
				documents: [deviceDoc("only-a")],
				sessions: [session("loose-a")],
				dailyGoalChanges: [goal],
			}),
			server: server(),
			...asB,
			firstSyncAnswer: "add",
		});
		expect(result.push.uploads).toEqual(["only-a"]);
		expect(result.push.sessions).toEqual([session("loose-a")]);
		expect(result.push.dailyGoalChanges).toEqual([goal]);
	});

	it("never deletes B's Library when A keeps it here and B signs back in (H3)", () => {
		// B synced this device: b1 is in B's account and here, read in a Session.
		const accountB = server({
			generation: "gen-b",
			documents: [serverDoc("b1", read(3, 2_000))],
			sessions: [session("s-b", { documentId: "b1" })],
		});
		const deviceB = device({
			generation: "gen-b",
			documents: [deviceDoc("b1", read(3, 2_000))],
			sessions: [session("s-b", { documentId: "b1" })],
		});
		// A signs in and keeps B's documents here.
		const accountA = server({ generation: "gen-a" });
		const asA = { account: "acct-a", otherAccount: "acct-b" } as const;
		expect(
			run({
				device: { ...deviceB, generation: null },
				server: accountA,
				...asA,
			}),
		).toEqual({ status: "question", documents: 1 });
		const kept = synced({
			device: { ...deviceB, generation: null },
			server: accountA,
			...asA,
			firstSyncAnswer: "keep",
		});
		nothingSent(kept);
		expect(docIn(kept.device, "b1")).toMatchObject({
			deviceOnly: true,
			keptFor: "acct-b",
		});
		// A's later passes send nothing of B's either.
		nothingSent(
			synced({ device: kept.device, server: kept.server, account: "acct-a" }),
		);
		// B signs back in: no question, nothing deleted, B's account as it was.
		const back = synced({
			device: { ...kept.device, generation: null },
			server: accountB,
			account: "acct-b",
			otherAccount: "acct-a",
		});
		expect(back.push.tombstones).toEqual([]);
		expect(back.server).toEqual(accountB);
		const b1 = back.device.documents.find((doc) => doc.id === "b1");
		expect(b1?.deviceOnly).toBe(false);
		expect(b1).not.toHaveProperty("keptFor");
		expect(back.device.sessions).toEqual([
			session("s-b", { documentId: "b1" }),
		]);
	});

	it("sends A's held records to A when A signs back in (L3)", () => {
		const held = synced({
			device: device({
				generation: null,
				sessions: [session("loose-a")],
				dailyGoalChanges: [goal],
				trainingResults: [drill],
			}),
			server: server({ generation: "gen-b" }),
			...asB,
		});
		const back = synced({
			device: { ...held.device, generation: null },
			server: server({ generation: "gen-a" }),
			account: "acct-a",
			otherAccount: "acct-b",
		});
		expect(back.push.sessions).toEqual([session("loose-a")]);
		expect(back.push.dailyGoalChanges).toEqual([goal]);
		expect(back.push.trainingResults).toEqual([drill]);
		expect(back.device.sessions).toEqual([session("loose-a")]);
		expect(back.device.dailyGoalChanges).toEqual([goal]);
		expect(back.device.trainingResults).toEqual([drill]);
	});

	it("keeps what is held for A held when a third Account signs in", () => {
		const held = synced({
			device: device({ generation: null, dailyGoalChanges: [goal] }),
			server: server({ generation: "gen-b" }),
			...asB,
		});
		const third = synced({
			device: { ...held.device, generation: null },
			server: server({ generation: "gen-c" }),
			account: "acct-c",
			otherAccount: "acct-b",
			firstSyncAnswer: "add",
		});
		expect(third.push.dailyGoalChanges).toEqual([]);
		expect(third.device.dailyGoalChanges).toEqual([
			{ ...goal, keptFor: "acct-a" },
		]);
	});
});

describe("a new import waits before it goes up (H2, M3)", () => {
	const fresh = (until: number) =>
		deviceDoc("new", { contentHash: "new-text", holdUntil: until });

	it("leaves a held import out of the upload and the push, and downloads no copy of it", () => {
		const result = synced({
			device: device({
				documents: [fresh(NOW + 1)],
				sessions: [session("on-new", { documentId: "new" })],
			}),
			server: server({
				documents: [serverDoc("acct", { contentHash: "new-text" })],
			}),
		});
		expect(result.push.uploads).toEqual([]);
		expect(result.push.documents).toEqual([]);
		expect(result.push.sessions).toEqual([]);
		expect(result.downloads).toEqual([]);
		expect(result.writes).toEqual([]);
		expect(result.holdEnds).toBe(NOW + 1);
	});

	it("asks nothing about a held import at First sync", () => {
		const result = synced({
			device: device({ generation: null, documents: [fresh(NOW + 1)] }),
			server: server({ documents: [serverDoc("acct")] }),
		});
		expect(result.push.uploads).toEqual([]);
		expect(docIn(result.device, "new")).toMatchObject({ holdUntil: NOW + 1 });
	});

	it("uploads it once its hold has ended", () => {
		const result = synced({
			device: device({ documents: [fresh(NOW)] }),
			server: server(),
		});
		expect(result.push.uploads).toEqual(["new"]);
		expect(result.holdEnds).toBeNull();
	});

	it("uploads it at once in the pass the page sends as it goes away", () => {
		const result = synced({
			device: device({ documents: [fresh(NOW + 30_000)] }),
			server: server(),
			sendHeld: true,
		});
		expect(result.push.uploads).toEqual(["new"]);
	});
});
