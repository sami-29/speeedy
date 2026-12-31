import { describe, expect, it } from "vitest";
import {
	applyPush,
	mergeDocument,
	type Push,
	type SyncDocument,
	SyncError,
	syncDevice,
	syncedCopies,
	syncFields,
} from "../src/index.ts";
import {
	device,
	deviceDoc,
	NOW,
	server,
	serverDoc,
	synced,
	writesOf,
} from "./fixtures.ts";

// A text's own speed syncs (ticket 143): the document record carries the Text Speed and the
// time it changed, and the later change wins as the language override's does. A record with
// neither field never had one, or comes from an app older than Text Speeds.

const push = (overrides: Partial<Push> = {}): Push => ({
	documents: [],
	uploads: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
	...overrides,
});

const speedOf = (doc: SyncDocument) => ({
	wpm: doc.wpm,
	wpmChangedAt: doc.wpmChangedAt,
});

describe("one text's speed from two places", () => {
	it("keeps the later change, in either order", () => {
		const phone = serverDoc("a", { wpm: 300, wpmChangedAt: 2_000 });
		const laptop = serverDoc("a", { wpm: 450, wpmChangedAt: 3_000 });
		expect(speedOf(mergeDocument(phone, laptop))).toEqual({
			wpm: 450,
			wpmChangedAt: 3_000,
		});
		expect(mergeDocument(laptop, phone)).toEqual(mergeDocument(phone, laptop));
	});

	it("lets a later clear win over an earlier speed", () => {
		const set = serverDoc("a", { wpm: 450, wpmChangedAt: 1_000 });
		const cleared = serverDoc("a", { wpm: null, wpmChangedAt: 2_000 });
		expect(speedOf(mergeDocument(set, cleared))).toEqual({
			wpm: null,
			wpmChangedAt: 2_000,
		});
		expect(speedOf(mergeDocument(cleared, set))).toEqual({
			wpm: null,
			wpmChangedAt: 2_000,
		});
	});

	it("keeps a speed over a copy that never had one, as an older app sends", () => {
		const set = serverDoc("a", { wpm: 450, wpmChangedAt: 1 });
		const older = serverDoc("a");
		expect(speedOf(mergeDocument(set, older))).toEqual({
			wpm: 450,
			wpmChangedAt: 1,
		});
		expect(speedOf(mergeDocument(older, set))).toEqual({
			wpm: 450,
			wpmChangedAt: 1,
		});
	});

	it("adds no fields to two copies that never had a speed", () => {
		const merged = mergeDocument(serverDoc("a"), serverDoc("a"));
		expect(Object.keys(merged)).not.toContain("wpm");
		expect(Object.keys(merged)).not.toContain("wpmChangedAt");
	});

	it("leaves the other fields to their own times", () => {
		const phone = serverDoc("a", {
			wpm: 450,
			wpmChangedAt: 1_000,
			title: "Phone",
			titleChangedAt: 5_000,
		});
		const laptop = serverDoc("a", { wpm: 300, wpmChangedAt: 4_000 });
		expect(mergeDocument(phone, laptop)).toMatchObject({
			title: "Phone",
			wpm: 300,
		});
	});
});

describe("the fields that sync", () => {
	it("carry the speed and its time", () => {
		const doc = deviceDoc("a", { wpm: 450, wpmChangedAt: 1_000 });
		expect(speedOf(syncFields(doc))).toEqual({ wpm: 450, wpmChangedAt: 1_000 });
		const cleared = deviceDoc("a", { wpm: null, wpmChangedAt: 2_000 });
		expect(speedOf(syncFields(cleared))).toEqual({
			wpm: null,
			wpmChangedAt: 2_000,
		});
	});

	it("leave both out for a text whose speed never changed", () => {
		const fields = syncFields(deviceDoc("a"));
		expect(Object.keys(fields)).not.toContain("wpm");
		expect(Object.keys(fields)).not.toContain("wpmChangedAt");
	});
});

describe("a device's pass", () => {
	it("sends a speed changed here, and takes one changed elsewhere", () => {
		const here = syncDevice({
			device: device({
				documents: [deviceDoc("a", { wpm: 450, wpmChangedAt: 3_000 })],
			}),
			server: server({ documents: [serverDoc("a")] }),
			now: NOW,
			newId: () => "new",
		});
		expect(here.status).toBe("synced");
		if (here.status !== "synced") return;
		expect(here.push.documents.map(speedOf)).toEqual([
			{ wpm: 450, wpmChangedAt: 3_000 },
		]);

		const there = syncDevice({
			device: device({ documents: [deviceDoc("a")] }),
			server: here.server,
			now: NOW,
			newId: () => "new",
		});
		expect(there.status).toBe("synced");
		if (there.status !== "synced") return;
		const [update] = writesOf(there, "update-document");
		expect(update && speedOf(update.document)).toEqual({
			wpm: 450,
			wpmChangedAt: 3_000,
		});
	});

	it("sends nothing about a text kept on this device only", () => {
		const result = syncDevice({
			device: device({
				documents: [
					deviceDoc("a", {
						wpm: 450,
						wpmChangedAt: 3_000,
						deviceOnly: true,
						deviceOnlyChangedAt: 2_000,
					}),
				],
			}),
			server: server(),
			now: NOW,
			newId: () => "new",
		});
		expect(result.status).toBe("synced");
		if (result.status !== "synced") return;
		expect(result.push.documents).toEqual([]);
		expect(result.push.uploads).toEqual([]);
		expect(JSON.stringify(result.push)).not.toContain("450");
	});

	it("merges two copies of one text under two IDs by the later speed", () => {
		const result = syncDevice({
			device: device({
				documents: [
					deviceDoc("here", {
						contentHash: "same",
						wpm: 300,
						wpmChangedAt: 5_000,
						owner: "acct",
					}),
				],
			}),
			server: server({
				documents: [
					serverDoc("there", {
						contentHash: "same",
						wpm: 450,
						wpmChangedAt: 4_000,
					}),
				],
			}),
			now: NOW,
			newId: () => "new",
			account: "acct",
		});
		expect(result.status).toBe("synced");
		if (result.status !== "synced") return;
		const held = result.server.documents.find((each) => each.id === "there");
		expect(held && speedOf(held)).toEqual({ wpm: 300, wpmChangedAt: 5_000 });
	});
});

describe("the server's guard", () => {
	const invalid = (doc: unknown) => {
		let caught: unknown;
		try {
			applyPush(server(), push({ documents: [doc as SyncDocument] }));
		} catch (error) {
			caught = error;
		}
		expect(caught, JSON.stringify(doc)).toBeInstanceOf(SyncError);
	};

	it("takes a record without either field, and keeps the speed it holds", () => {
		const start = server({
			documents: [serverDoc("a", { wpm: 450, wpmChangedAt: 2_000 })],
		});
		const result = applyPush(start, push({ documents: [serverDoc("a")] }));
		expect(speedOf(result.server.documents[0] as SyncDocument)).toEqual({
			wpm: 450,
			wpmChangedAt: 2_000,
		});
	});

	it("refuses one field without the other", () => {
		invalid({ ...serverDoc("a"), wpm: 450 });
		invalid({ ...serverDoc("a"), wpm: null });
		invalid({ ...serverDoc("a"), wpmChangedAt: 2_000 });
	});

	it("refuses a speed or a time out of range", () => {
		for (const wpm of [
			99,
			1601,
			300.5,
			Number.NaN,
			"450",
			Number.POSITIVE_INFINITY,
		])
			invalid({ ...serverDoc("a"), wpm, wpmChangedAt: 2_000 });
		for (const wpmChangedAt of [0, -1, 1.5, Number.NaN, "2000", 9e15])
			invalid({ ...serverDoc("a"), wpm: 450, wpmChangedAt });
	});
});

describe("signing out", () => {
	it("removes a text whose speed the account holds, and keeps one changed here since", () => {
		const copies = syncedCopies({
			account: "acct",
			device: device({
				documents: [
					deviceDoc("same", { owner: "acct", wpm: 450, wpmChangedAt: 2_000 }),
					deviceDoc("ahead", { owner: "acct", wpm: 600, wpmChangedAt: 3_000 }),
				],
			}),
			server: server({
				documents: [
					serverDoc("same", { wpm: 450, wpmChangedAt: 2_000 }),
					serverDoc("ahead", { wpm: 450, wpmChangedAt: 2_000 }),
				],
			}),
		});
		expect(copies.documents).toEqual(["same"]);
		expect(copies.unsynced).toBe(1);
	});
});

describe("a time on this device the account would refuse", () => {
	const DAY = 86_400_000;

	for (const bad of [8.64e15 + 1, 1234.5, 0.5, 1e300]) {
		it(`is brought down to now, kept here and sent, at ${bad}`, () => {
			const result = synced({
				device: device({
					documents: [deviceDoc("a", { wpm: 450, wpmChangedAt: bad })],
				}),
				server: server({
					documents: [serverDoc("a", { wpm: 300, wpmChangedAt: 2_000 })],
				}),
			});
			expect(result.push.documents.map(speedOf)).toEqual([
				{ wpm: 450, wpmChangedAt: NOW },
			]);
			const [update] = writesOf(result, "update-document");
			expect(update && speedOf(update.document)).toEqual({
				wpm: 450,
				wpmChangedAt: NOW,
			});
		});
	}

	// A clock that runs fast still stamps times: they go up as they are, however far ahead.
	for (const ahead of [NOW + 2 * DAY, NOW + 400 * DAY, 8.64e15]) {
		it(`keeps a time ahead of this clock as it is, at ${ahead}`, () => {
			const result = synced({
				device: device({
					documents: [deviceDoc("a", { wpm: 450, wpmChangedAt: ahead })],
				}),
				server: server({ documents: [serverDoc("a")] }),
			});
			expect(result.push.documents.map(speedOf)).toEqual([
				{ wpm: 450, wpmChangedAt: ahead },
			]);
		});
	}

	it("writes nothing and sends nothing when the account already holds the copy here", () => {
		const held = { wpm: 450, wpmChangedAt: 2_000 };
		const result = synced({
			device: device({ documents: [deviceDoc("a", held)] }),
			server: server({ documents: [serverDoc("a", held)] }),
		});
		expect(result.push.documents).toEqual([]);
		expect(writesOf(result, "update-document")).toEqual([]);
	});

	it("leaves a record the account would refuse out of the push, and sends the rest", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("a", { progress: 1.5, positionChangedAt: 3_000 }),
					deviceDoc("b", { title: "Renamed", titleChangedAt: 3_000 }),
				],
			}),
			server: server({ documents: [serverDoc("a"), serverDoc("b")] }),
		});
		expect(result.push.documents.map((doc) => doc.id)).toEqual(["b"]);
	});
});
