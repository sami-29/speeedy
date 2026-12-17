import { describe, expect, it } from "vitest";
import {
	device,
	deviceDoc,
	docIn,
	server,
	serverDoc,
	session,
	synced,
	writesOf,
} from "./fixtures.ts";

// A document listed here from the account whose text never arrived (ticket 55), then the
// server copy was wiped: Sync turned off and on, or the Account deleted after Plus ended
// (ticket 56). This device cannot upload a text it never had, so no pass may try forever, and
// the reader is told the text is gone rather than losing the document without a word.

const ACCOUNT = "acct-a";
const textless = (id: string, overrides = {}) =>
	deviceDoc(id, {
		owner: ACCOUNT,
		awaitingText: true,
		title: `Never downloaded ${id}`,
		position: { block: 3, offset: 4 },
		positionChangedAt: 900,
		...overrides,
	});

describe("a document whose text never reached this device (ticket 56)", () => {
	it("is marked gone, not uploaded or announced, after the account was wiped", () => {
		const result = synced({
			device: device({ generation: "g-old", documents: [textless("d1")] }),
			server: server({ generation: "g-new" }),
			account: ACCOUNT,
		});
		expect(result.push.uploads).toEqual([]);
		expect(result.push.documents).toEqual([]);
		expect(writesOf(result, "text-gone")).toEqual([
			{ kind: "text-gone", id: "d1", gone: true },
		]);
		// The reader still sees it, with its title and where they had got to.
		expect(docIn(result.device, "d1")).toMatchObject({
			title: "Never downloaded d1",
			textGone: true,
		});
		expect(writesOf(result, "remove-document")).toEqual([]);
	});

	it("changes nothing on the next pass, so no pass repeats it forever", () => {
		const first = synced({
			device: device({ generation: "g-old", documents: [textless("d1")] }),
			server: server({ generation: "g-new" }),
			account: ACCOUNT,
		});
		const second = synced({
			device: first.device,
			server: first.server,
			account: ACCOUNT,
		});
		expect(second.writes).toEqual([]);
		expect(second.push.documents).toEqual([]);
		expect(second.push.uploads).toEqual([]);
	});

	it("is not counted in First sync's question, which asks only about texts this device has", () => {
		const result = synced({
			device: device({
				generation: "g-old",
				documents: [textless("d1"), deviceDoc("d2", { owner: ACCOUNT })],
			}),
			server: server({ generation: "g-new", documents: [serverDoc("other")] }),
			account: ACCOUNT,
			firstSyncAnswer: "add",
		});
		expect(result.push.uploads).toEqual(["d2"]);
	});

	it("leaves the question out when it is the only document the account lacks", () => {
		const result = synced({
			device: device({ generation: "g-old", documents: [textless("d1")] }),
			server: server({ generation: "g-new", documents: [serverDoc("other")] }),
			account: ACCOUNT,
		});
		expect(writesOf(result, "text-gone")).toHaveLength(1);
		expect(result.downloads).toEqual(["other"]);
	});

	it("comes back when the account holds its text again, under its ID or another", () => {
		const gone = textless("d1", { textGone: true });
		const sameId = synced({
			device: device({ generation: "g-new", documents: [gone] }),
			server: server({ generation: "g-new", documents: [serverDoc("d1")] }),
			account: ACCOUNT,
		});
		expect(writesOf(sameId, "text-gone")).toEqual([
			{ kind: "text-gone", id: "d1", gone: false },
		]);
		expect(docIn(sameId.device, "d1")).not.toHaveProperty("textGone");

		const twin = synced({
			device: device({ generation: "g-new", documents: [gone] }),
			server: server({
				generation: "g-new",
				documents: [serverDoc("d9", { contentHash: "hash-d1" })],
			}),
			account: ACCOUNT,
		});
		expect(writesOf(twin, "rekey-document")).toEqual([
			{ kind: "rekey-document", from: "d1", to: "d9" },
		]);
		expect(docIn(twin.device, "d9")).not.toHaveProperty("textGone");
	});

	it("keeps its reading history going up: a Session never waits on a text", () => {
		const result = synced({
			device: device({
				generation: "g-old",
				documents: [textless("d1")],
				sessions: [session("s1", { documentId: "d1", owner: ACCOUNT })],
			}),
			server: server({ generation: "g-new" }),
			account: ACCOUNT,
		});
		expect(result.push.sessions.map((each) => each.id)).toEqual(["s1"]);
	});

	it("is left alone when another Account's", () => {
		const result = synced({
			device: device({
				generation: "g-old",
				documents: [textless("d1", { owner: "acct-b" })],
			}),
			server: server({ generation: "g-new" }),
			account: ACCOUNT,
		});
		expect(result.writes).toEqual([]);
	});
});
