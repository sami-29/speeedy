import { describe, expect, it } from "vitest";
import { syncedCopies } from "../src/index.ts";
import { device, deviceDoc, server, serverDoc, session } from "./fixtures.ts";

// "Also remove my synced Library from this device" (ticket 49, 56): signing out on a shared
// device may take away what the account already holds, and nothing else. A document kept on
// this device only, another reader's, or one with a change the account has not got yet stays,
// and the reader is told how many such changes stayed.

const ME = "acct-me";

describe("what signing out may remove from this device", () => {
	it("is the Account's documents and Sessions the account holds just as they are here", () => {
		const copies = syncedCopies({
			account: ME,
			device: device({
				documents: [deviceDoc("d1", { owner: ME })],
				sessions: [session("s1", { owner: ME, documentId: "d1" })],
			}),
			server: server({
				documents: [serverDoc("d1")],
				sessions: [session("s1", { documentId: "d1" })],
			}),
		});
		expect(copies.documents).toEqual(["d1"]);
		expect(copies.sessions).toEqual(["s1"]);
		expect(copies.unsynced).toBe(0);
	});

	it("never takes a document kept on this device only, or another reader's", () => {
		const copies = syncedCopies({
			account: ME,
			device: device({
				documents: [
					deviceDoc("kept", {
						owner: ME,
						deviceOnly: true,
						deviceOnlyChangedAt: 5,
					}),
					deviceDoc("signed-out"),
					deviceDoc("theirs", { owner: "acct-other" }),
				],
				sessions: [
					session("local", { owner: ME, localOnly: true }),
					session("their-session", { owner: "acct-other" }),
				],
			}),
			// Even were the account to list the same IDs.
			server: server({
				documents: [
					serverDoc("kept"),
					serverDoc("signed-out"),
					serverDoc("theirs"),
				],
				sessions: [session("local"), session("their-session")],
			}),
		});
		expect(copies.documents).toEqual([]);
		expect(copies.sessions).toEqual([]);
		// None of these is the Account's to sync, so none is a change waiting.
		expect(copies.unsynced).toBe(0);
	});

	it("keeps what has a change the account has not got yet, and counts it", () => {
		const copies = syncedCopies({
			account: ME,
			device: device({
				documents: [
					// Read further here than the account knows.
					deviceDoc("ahead", {
						owner: ME,
						position: { block: 4, offset: 0 },
						positionChangedAt: 900,
					}),
					// New here: the account never had it.
					deviceDoc("new", { owner: ME }),
					// The account holds an older Position: nothing here is newer.
					deviceDoc("behind", { owner: ME, positionChangedAt: 10 }),
				],
				sessions: [
					session("longer", { owner: ME, activeMs: 120_000 }),
					session("unsent", { owner: ME }),
				],
				tombstones: [
					{ id: "deleted", contentHash: "hash-x", deletedAt: 7, owner: ME },
				],
			}),
			server: server({
				documents: [
					serverDoc("ahead"),
					serverDoc("behind", {
						positionChangedAt: 20,
						position: { block: 1, offset: 0 },
					}),
					serverDoc("deleted", { contentHash: "hash-x" }),
				],
				sessions: [session("longer", { activeMs: 60_000 })],
			}),
		});
		expect(copies.documents).toEqual(["behind"]);
		expect(copies.sessions).toEqual([]);
		// ahead, new, longer, unsent and the delete.
		expect(copies.unsynced).toBe(5);
	});

	it("keeps a document whose text never arrived and the account no longer has", () => {
		const copies = syncedCopies({
			account: ME,
			device: device({
				documents: [
					deviceDoc("gone", { owner: ME, awaitingText: true, textGone: true }),
					deviceDoc("waiting", { owner: ME, awaitingText: true }),
				],
			}),
			server: server({ documents: [serverDoc("waiting")] }),
		});
		// One still in the account goes; one only this device lists stays.
		expect(copies.documents).toEqual(["waiting"]);
	});

	it("counts a setting changed here that the account has not got", () => {
		const copies = syncedCopies({
			account: ME,
			device: device({
				settings: {
					wpm: { value: 500, changedAt: 9, owner: ME },
					chunkSize: { value: 2, changedAt: 3, owner: ME },
				},
			}),
			server: server({ settings: { chunkSize: { value: 2, changedAt: 3 } } }),
		});
		expect(copies.unsynced).toBe(1);
	});
});
