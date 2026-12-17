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
		const mine = deviceDoc("a", {
			owner: "acct-a",
			deviceOnly: true,
			deviceOnlyChangedAt: 4_000,
			deviceOnlyBy: "acct-a",
		});
		const result = synced({
			device: device({
				documents: [mine],
				sessions: [session("after", { documentId: "a" })],
			}),
			server: server({ documents: [serverDoc("a")] }),
			account: "acct-a",
		});
		expect(result.push.tombstones).toEqual([
			{ id: "a", contentHash: "hash-a", deletedAt: 4_000 },
		]);
		expect(result.push.documents).toEqual([]);
		expect(result.push.sessions).toEqual([]);
		expect(result.server.documents).toEqual([]);
		expect(result.device.documents).toEqual([mine]);
		expect(writesOf(result, "remove-document")).toEqual([]);
	});

	describe("deletes only when the Account that owns the document set it (Gate M2)", () => {
		const onServer = server({ documents: [serverDoc("a")] });
		const kept = (over: Partial<DeviceDocument>) =>
			deviceDoc("a", { deviceOnly: true, deviceOnlyChangedAt: 4_000, ...over });

		it("deletes nothing of A's when B, or someone signed out, set it on A's document", () => {
			for (const by of [{ deviceOnlyBy: "acct-b" }, {}]) {
				const result = synced({
					device: device({ documents: [kept({ owner: "acct-a", ...by })] }),
					server: onServer,
					account: "acct-a",
				});
				expect(result.push.tombstones).toEqual([]);
				expect(result.server.documents).toEqual(onServer.documents);
			}
		});

		it("deletes nothing when the document has no owner, or another Account is signed in", () => {
			const cases = [
				{ doc: kept({ deviceOnlyBy: "acct-a" }), account: "acct-a" },
				{
					doc: kept({ owner: "acct-a", deviceOnlyBy: "acct-a" }),
					account: "acct-b",
				},
			];
			for (const { doc, account } of cases) {
				const result = synced({
					device: device({ documents: [doc] }),
					server: onServer,
					account,
				});
				expect(result.push.tombstones).toEqual([]);
			}
		});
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

	it("stamps Keep with the Account that answered, so only it can make a delete of it (Gate M2)", () => {
		const result = synced({
			...mixed(),
			firstSyncAnswer: "keep",
			account: "acct-a",
		});
		expect(writesOf(result, "set-device-only")).toEqual([
			{ kind: "set-device-only", id: "one", at: NOW, by: "acct-a" },
			{ kind: "set-device-only", id: "two", at: NOW, by: "acct-a" },
		]);
		expect(docIn(result.device, "one")).toMatchObject({
			deviceOnly: true,
			deviceOnlyBy: "acct-a",
		});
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

	describe("at First sync, to an account that holds documents", () => {
		const first = {
			device: device({ generation: null, documents: [fresh(NOW + 1)] }),
			server: server({ documents: [serverDoc("acct")] }),
		};

		it("asks about a held import with the rest, since no later pass will", () => {
			expect(run(first)).toEqual({ status: "question", documents: 1 });
		});

		it("keeps it on this device only when the reader answers Keep", () => {
			const kept = synced({ ...first, firstSyncAnswer: "keep" });
			expect(kept.push.uploads).toEqual([]);
			expect(docIn(kept.device, "new")).toMatchObject({ deviceOnly: true });
		});

		it("still waits out its hold when the reader answers Add", () => {
			const added = synced({ ...first, firstSyncAnswer: "add" });
			expect(added.push.uploads).toEqual([]);
			expect(added.holdEnds).toBe(NOW + 1);
			expect(docIn(added.device, "new")).toMatchObject({ deviceOnly: false });
		});
	});

	it("holds nothing the account already has under the same ID: its Position merges", () => {
		const result = synced({
			device: device({ documents: [fresh(NOW + 1)] }),
			server: server({
				documents: [
					serverDoc("new", { contentHash: "new-text", ...read(2, 5_000) }),
				],
			}),
		});
		expect(docIn(result.device, "new")).toMatchObject({
			position: { block: 2, offset: 0 },
		});
		expect(result.holdEnds).toBeNull();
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

describe("records another Account owns (issue 112)", () => {
	// Every record carries the Account signed in when it was made. Reader A used this
	// device; reader B signs in. A's records are A's: none goes up to B, none is asked
	// about, and none ever acts as a delete.
	const goal = {
		id: "goal-a",
		minutes: 20,
		effectiveDate: "2026-11-01",
		changedAt: 10,
		owner: "acct-a",
	};
	const drill = {
		id: "drill-a",
		kind: "flash",
		completedAt: 20,
		scores: { wpm: 300 },
		owner: "acct-a",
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

	it("sends none of A's records to B and asks nothing", () => {
		const mine = device({
			generation: null,
			documents: [deviceDoc("doc-a", { owner: "acct-a" })],
			sessions: [
				session("read-a", { documentId: "doc-a", owner: "acct-a" }),
				session("loose-a", { owner: "acct-a" }),
			],
			dailyGoalChanges: [goal],
			trainingResults: [drill],
		});
		const result = synced({
			device: mine,
			server: server({ documents: [serverDoc("doc-b")] }),
			account: "acct-b",
		});
		nothingSent(result);
		expect(docIn(result.device, "doc-a")).toEqual(mine.documents[0]);
		expect(result.device.sessions).toEqual(
			expect.arrayContaining(mine.sessions),
		);
		expect(result.device.dailyGoalChanges).toEqual([goal]);
		expect(result.device.trainingResults).toEqual([drill]);
		// B's next pass, no longer a First sync, sends nothing of A's either.
		nothingSent(
			synced({
				device: result.device,
				server: result.server,
				account: "acct-b",
			}),
		);
	});

	it("never deletes B's copy of a text A keeps on this device only (R3)", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("shared", {
						owner: "acct-a",
						deviceOnly: true,
						deviceOnlyChangedAt: 9_000,
					}),
				],
			}),
			server: server({ documents: [serverDoc("shared")] }),
			account: "acct-b",
		});
		nothingSent(result);
	});

	it("makes what syncs to an Account that Account's, so the next reader cannot take it", () => {
		const loose = {
			id: "goal-x",
			minutes: 15,
			effectiveDate: "2026-11-02",
			changedAt: 11,
		};
		const asA = synced({
			device: device({
				generation: null,
				documents: [
					deviceDoc("mine"),
					deviceDoc("private", { deviceOnly: true }),
				],
				sessions: [session("s-mine", { documentId: "mine" })],
				dailyGoalChanges: [loose],
			}),
			server: server({
				documents: [serverDoc("theirs")],
				sessions: [session("s-theirs", { documentId: "theirs" })],
			}),
			account: "acct-a",
			firstSyncAnswer: "add",
		});
		// Nothing about owners goes to the server.
		expect(asA.push.sessions).toEqual([
			session("s-mine", { documentId: "mine" }),
		]);
		expect(asA.push.dailyGoalChanges).toEqual([loose]);
		const owners = (records: readonly { id: string; owner?: string }[]) =>
			Object.fromEntries(records.map((each) => [each.id, each.owner]));
		expect(owners(asA.device.documents)).toEqual({
			mine: "acct-a",
			theirs: "acct-a",
			private: undefined,
		});
		expect(owners(asA.device.sessions)).toEqual({
			"s-mine": "acct-a",
			"s-theirs": "acct-a",
		});
		expect(owners(asA.device.dailyGoalChanges)).toEqual({ "goal-x": "acct-a" });
		// B signs in next: A's synced records stay A's.
		const asB = synced({
			device: { ...asA.device, generation: null },
			server: server({ generation: "gen-b" }),
			account: "acct-b",
		});
		expect(asB.push.uploads).toEqual([]);
		expect(asB.push.sessions).toEqual([]);
		expect(asB.push.dailyGoalChanges).toEqual([]);
	});

	describe("records made signed out, on a device another Account used (issue 111)", () => {
		const loose = {
			device: device({
				generation: null,
				documents: [deviceDoc("signed-out")],
				sessions: [
					session("s-doc", { documentId: "signed-out" }),
					session("s-loose"),
				],
				dailyGoalChanges: [{ ...goal, id: "goal-x", owner: undefined }],
				trainingResults: [{ ...drill, id: "drill-x", owner: undefined }],
			}),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		};

		it("asks before any goes up, even to an empty account", () => {
			expect(run(loose)).toEqual({
				status: "question",
				documents: 1,
				records: 4,
			});
			const added = synced({ ...loose, firstSyncAnswer: "add" });
			expect(added.push.uploads).toEqual(["signed-out"]);
			expect(added.push.sessions.map((each) => each.id)).toEqual([
				"s-doc",
				"s-loose",
			]);
			expect(added.push.dailyGoalChanges.map((each) => each.id)).toEqual([
				"goal-x",
			]);
		});

		it("asks about loose reading records when there is no document", () => {
			expect(
				run({ ...loose, device: { ...loose.device, documents: [] } }),
			).toEqual({ status: "question", documents: 0, records: 4 });
		});

		it("keeps them on this device for nobody when the reader answers Keep", () => {
			const kept = synced({ ...loose, firstSyncAnswer: "keep" });
			nothingSent(kept);
			expect(writesOf(kept, "set-device-only")).toEqual([
				{ kind: "set-device-only", id: "signed-out", at: NOW, by: "acct-b" },
			]);
			expect(docIn(kept.device, "signed-out")).not.toHaveProperty("owner");
			// No later pass, by anyone, sends them.
			for (const account of ["acct-b", "acct-a"]) {
				nothingSent(
					synced({
						device: kept.device,
						server: server({ generation: kept.generation }),
						account,
					}),
				);
			}
		});

		it("does not ask on a device no other Account used", () => {
			const { otherAccount: _, ...first } = loose;
			const result = synced(first);
			expect(result.push.uploads).toEqual(["signed-out"]);
		});

		describe("an import made signed out, still in its hold (Gate M3)", () => {
			const held = {
				device: device({
					generation: null,
					documents: [deviceDoc("fresh", { holdUntil: NOW + 1 })],
				}),
				server: server(),
				account: "acct-b",
				otherAccount: "acct-a",
			};

			it("is counted in the question", () => {
				expect(run(held)).toEqual({
					status: "question",
					documents: 1,
					records: 0,
				});
			});

			it("stays on this device after Keep, once its hold has ended too", () => {
				const kept = synced({ ...held, firstSyncAnswer: "keep" });
				nothingSent(kept);
				expect(writesOf(kept, "set-device-only")).toEqual([
					{ kind: "set-device-only", id: "fresh", at: NOW, by: "acct-b" },
				]);
				expect(kept.holdEnds).toBeNull();
				nothingSent(
					synced({
						device: kept.device,
						server: kept.server,
						account: "acct-b",
						now: NOW + 60_000,
					}),
				);
			});

			it("keeps its hold after Add", () => {
				const added = synced({ ...held, firstSyncAnswer: "add" });
				expect(added.push.uploads).toEqual([]);
				expect(writesOf(added, "set-device-only")).toEqual([]);
				expect(added.holdEnds).toBe(NOW + 1);
			});

			it("is not asked about when the signed-in Account made it", () => {
				const mine = {
					...held,
					device: device({
						generation: null,
						documents: [
							deviceDoc("fresh", { holdUntil: NOW + 1, owner: "acct-b" }),
						],
					}),
				};
				expect(run(mine)).toMatchObject({ status: "synced" });
			});
		});
	});
});

describe("a delete made here goes only to the Account signed in when it was made (Gate L3)", () => {
	const deleted = {
		id: "a",
		contentHash: "hash-a",
		deletedAt: 2_000,
		owner: "acct-a",
	};
	const sent = { id: "a", contentHash: "hash-a", deletedAt: 2_000 };

	it("is neither sent to another Account nor dropped by its pass", () => {
		for (const held of [server({ documents: [serverDoc("a")] }), server()]) {
			const asB = synced({
				device: device({ tombstones: [deleted] }),
				server: held,
				account: "acct-b",
			});
			expect(asB.push.tombstones).toEqual([]);
			expect(writesOf(asB, "drop-tombstone")).toEqual([]);
			expect(asB.device.tombstones).toEqual([deleted]);
		}
	});

	it("goes to its own Account, without its owner, and is dropped then", () => {
		const asA = synced({
			device: device({ tombstones: [deleted] }),
			server: server({ documents: [serverDoc("a")] }),
			account: "acct-a",
		});
		expect(asA.push.tombstones).toEqual([sent]);
		expect(asA.server.documents).toEqual([]);
		expect(writesOf(asA, "drop-tombstone")).toEqual([
			{ kind: "drop-tombstone", id: "a" },
		]);
	});

	it("goes to whoever signs in when it was made signed out", () => {
		const { owner: _, ...unowned } = deleted;
		const asB = synced({
			device: device({ tombstones: [unowned] }),
			server: server({ documents: [serverDoc("a")] }),
			account: "acct-b",
		});
		expect(asB.push.tombstones).toEqual([sent]);
		expect(writesOf(asB, "drop-tombstone")).toEqual([
			{ kind: "drop-tombstone", id: "a" },
		]);
	});
});

describe("records made signed out after First sync (issue 113, M4)", () => {
	// B synced this device already; A had used it before. Then someone reads, imports and
	// drills signed out. B's next pass is no First sync, and still asks.
	const later = {
		device: device({
			documents: [
				deviceDoc("b-doc", { owner: "acct-b" }),
				deviceDoc("signed-out"),
				deviceDoc("b-new", { owner: "acct-b" }),
			],
			sessions: [session("s-loose")],
		}),
		server: server({ documents: [serverDoc("b-doc")] }),
		account: "acct-b",
		otherAccount: "acct-a",
	};

	it("asks before any of it goes up", () => {
		expect(run(later)).toEqual({
			status: "question",
			documents: 1,
			records: 1,
		});
	});

	it("keeps only what was made signed out when the reader answers Keep", () => {
		const kept = synced({ ...later, firstSyncAnswer: "keep" });
		// B's own new document still goes up.
		expect(kept.push.uploads).toEqual(["b-new"]);
		expect(kept.push.sessions).toEqual([]);
		expect(docIn(kept.device, "signed-out")).toMatchObject({
			deviceOnly: true,
		});
		expect(docIn(kept.device, "b-new")).toMatchObject({ deviceOnly: false });
	});

	it("asks nothing on a device no other Account used", () => {
		const { otherAccount: _, ...alone } = later;
		expect(synced(alone).push.uploads).toEqual(["b-new", "signed-out"]);
	});
});

describe("deletes made signed out (issue 113, N2)", () => {
	const deleted = {
		device: device({
			tombstones: [
				{ id: "b-doc", contentHash: "hash-b-doc", deletedAt: 9_000 },
			],
		}),
		server: server({ documents: [serverDoc("b-doc")] }),
		account: "acct-b",
		otherAccount: "acct-a",
	};

	it("asks before the delete goes to the account", () => {
		expect(run(deleted)).toEqual({
			status: "question",
			documents: 0,
			records: 1,
		});
	});

	it("leaves the account's copy alone when the reader answers Keep", () => {
		const kept = synced({ ...deleted, firstSyncAnswer: "keep" });
		expect(kept.push.tombstones).toEqual([]);
		expect(kept.server.documents.map((each) => each.id)).toEqual(["b-doc"]);
		expect(kept.device.tombstones).toEqual([]);
	});

	it("sends it when the reader answers Add", () => {
		const added = synced({ ...deleted, firstSyncAnswer: "add" });
		expect(added.push.tombstones.map((each) => each.id)).toEqual(["b-doc"]);
	});
});

describe("settings belong to the Account that changed them (issue 110)", () => {
	// Reader A hid the Library line on this shared device. Reader B signs in.
	const hiddenByA = {
		libraryLineHidden: { value: true, changedAt: 5_000, owner: "acct-a" },
	};

	it("never sends another Account's setting", () => {
		const result = synced({
			device: device({ generation: null, settings: hiddenByA }),
			server: server({ generation: "gen-b" }),
			account: "acct-b",
		});
		expect(result.push.settings).toEqual({});
		expect(result.server.settings).toEqual({});
	});

	it("shows the signed-in Account's own value on this device", () => {
		const result = synced({
			device: device({ settings: hiddenByA }),
			server: server({
				settings: { libraryLineHidden: { value: false, changedAt: 1_000 } },
			}),
			account: "acct-b",
		});
		expect(result.push.settings).toEqual({});
		expect(result.device.settings.libraryLineHidden).toMatchObject({
			value: false,
			owner: "acct-b",
		});
	});

	describe("changed signed out, on a device another Account used", () => {
		const signedOut = {
			device: device({
				settings: { libraryLineHidden: { value: true, changedAt: 5_000 } },
			}),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		};

		it("asks before it goes up", () => {
			expect(run(signedOut)).toEqual({
				status: "question",
				documents: 0,
				records: 1,
			});
		});

		it("sends it, as the signed-in Account's, when the reader answers Add", () => {
			const added = synced({ ...signedOut, firstSyncAnswer: "add" });
			expect(added.push.settings).toEqual({
				libraryLineHidden: { value: true, changedAt: 5_000 },
			});
			expect(added.device.settings.libraryLineHidden).toMatchObject({
				owner: "acct-b",
			});
		});

		it("keeps it on this device, and asks no more, when the reader answers Keep", () => {
			const kept = synced({ ...signedOut, firstSyncAnswer: "keep" });
			expect(kept.push.settings).toEqual({});
			expect(kept.device.settings.libraryLineHidden).toMatchObject({
				value: true,
			});
			const next = run({
				device: kept.device,
				server: kept.server,
				account: "acct-b",
				otherAccount: "acct-a",
			});
			expect(next).toMatchObject({ status: "synced" });
			expect(next.status === "synced" && next.push.settings).toEqual({});
		});
	});
});

describe("Undo after the delete reached the account (security review of 55, H1)", () => {
	const dead = { id: "a", contentHash: "hash-a", deletedAt: 1_000 };

	it("uploads the document again under a fresh ID when it was undone after the delete", () => {
		const result = synced({
			device: device({ documents: [deviceDoc("a", { revivedAt: 1_001 })] }),
			server: server({ tombstones: [dead] }),
			newId: () => "fresh",
		});
		expect(result.push.uploads).toEqual(["fresh"]);
		expect(docIn(result.device, "fresh")).toMatchObject({
			contentHash: "hash-a",
		});
		// Its new ID was never deleted, so nothing is left of the Undo.
		expect(docIn(result.device, "fresh")).not.toHaveProperty("revivedAt");
	});

	it("removes it when it was deleted elsewhere after the Undo", () => {
		const result = synced({
			device: device({ documents: [deviceDoc("a", { revivedAt: 1_000 })] }),
			server: server({ tombstones: [dead] }),
		});
		expect(writesOf(result, "remove-document")).toEqual([
			{ kind: "remove-document", id: "a" },
		]);
	});

	it("leaves a delete alone until its Undo runs out, and says when that is", () => {
		const input = {
			device: device({ tombstones: [{ ...dead, undoUntil: NOW + 10 }] }),
			server: server({ documents: [serverDoc("a")] }),
		};
		const held = synced({ ...input, now: NOW });
		expect(held.push.tombstones).toEqual([]);
		expect(held.writes).toEqual([]);
		expect(held.holdEnds).toBe(NOW + 10);

		for (const sent of [
			synced({ ...input, now: NOW + 10 }),
			synced({ ...input, now: NOW, sendHeld: true }),
			// The clock was put back since: the deadline means nothing.
			synced({ ...input, now: 999 }),
		]) {
			expect(sent.push.tombstones).toEqual([dead]);
			expect(sent.holdEnds).toBeNull();
		}
	});

	it("keeps a new import of a text whose delete is waiting, and uploads it after the delete", () => {
		const input = {
			device: device({
				documents: [deviceDoc("b", { contentHash: "hash-a" })],
				tombstones: [{ ...dead, undoUntil: NOW + 10 }],
			}),
			server: server({ documents: [serverDoc("a")] }),
		};
		const held = synced({ ...input, now: NOW });
		expect(writesOf(held, "rekey-document")).toEqual([]);
		expect(held.push.uploads).toEqual([]);
		const after = synced({
			device: held.device,
			server: held.server,
			now: NOW + 10,
		});
		expect(after.push.uploads).toEqual(["b"]);
		expect(docIn(after.device, "b")).toBeDefined();
	});
});
