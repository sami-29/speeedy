import { describe, expect, it } from "vitest";
import {
	announceDocument,
	downloadText,
	pullAll,
	pullSync,
	pushSync,
	readConsent,
	SYNC_PROTOCOL,
	saveConsent,
	uploadText,
} from "../src/lib/sync/transport.ts";

// What goes on the wire, as worker/src/sync.ts checks it: every Sync call names the protocol
// version, and every state-changing one is JSON (the same-site guard refuses anything else).

type Seen = { path: string; init: RequestInit };

function recorder(answer: () => Response) {
	const seen: Seen[] = [];
	const fetcher = (async (path: string, init: RequestInit) => {
		seen.push({ path, init });
		return answer();
	}) as unknown as typeof fetch;
	return { seen, fetcher };
}

const header = (init: RequestInit, name: string) =>
	new Headers(init.headers).get(name);

describe("Sync's requests", () => {
	it("name the protocol version", async () => {
		const { seen, fetcher } = recorder(() =>
			Response.json({ documents: [] }, { status: 200 }),
		);
		await pullSync(fetcher, null);
		expect(header(seen[0].init, "x-sync-protocol")).toBe(String(SYNC_PROTOCOL));
	});

	it("name protocol 3, the first whose passes know who owns each record (Gate H1)", () => {
		expect(SYNC_PROTOCOL).toBe(3);
	});

	it("upload a document's text as JSON", async () => {
		const { seen, fetcher } = recorder(() => Response.json({ ok: true }));
		const text = JSON.stringify({ version: 1, blocks: [] });
		expect(await uploadText(fetcher, "doc-1", text, "acct-a")).toBe(true);
		expect(seen[0].path).toBe("/api/sync/documents/doc-1");
		expect(seen[0].init.method).toBe("PUT");
		expect(header(seen[0].init, "content-type")).toBe("application/json");
		expect(header(seen[0].init, "x-sync-protocol")).toBe(String(SYNC_PROTOCOL));
		expect(seen[0].init.body).toBe(text);
	});

	it("name the Account a pass runs for on every call that changes the account (Gate M1)", async () => {
		const { seen, fetcher } = recorder(() =>
			Response.json({ cursor: "g.1", refused: [], status: "upload", id: "d" }),
		);
		const document = {
			id: "d",
			contentHash: "h",
			language: "en",
			title: "T",
			titleChangedAt: 0,
			languageOverride: null,
			languageOverrideChangedAt: 0,
			position: { block: 0, offset: 0 },
			progress: 0,
			positionChangedAt: 0,
		};
		await announceDocument(fetcher, document, 10, "acct-a");
		await uploadText(fetcher, "d", "{}", "acct-a");
		await pushSync(
			fetcher,
			{
				documents: [],
				uploads: [],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
			},
			"acct-a",
		);
		await downloadText(fetcher, "d", "acct-a");
		expect(seen.map((each) => header(each.init, "x-sync-account"))).toEqual([
			"acct-a",
			"acct-a",
			"acct-a",
			"acct-a",
		]);
	});

	it("say the account changed when the server says so", async () => {
		const changed = recorder(() =>
			Response.json({ error: "account_changed" }, { status: 409 }),
		);
		expect(await uploadText(changed.fetcher, "d", "{}", "acct-a")).toEqual({
			kind: "account-changed",
		});
	});
});

describe("pulling the whole account", () => {
	const page = (account: unknown, hasMore: boolean, cursor: string) => ({
		generation: "g",
		documents: [],
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
		cursor,
		reset: false,
		hasMore,
		usedBytes: 0,
		account,
	});

	it("refuses the pass when a later page is another Account's (Gate M1)", async () => {
		const pages = [page("acct-a", true, "g.1"), page("acct-b", false, "g.2")];
		const { seen, fetcher } = recorder(() =>
			Response.json(pages.shift() ?? {}),
		);
		expect(await pullAll(fetcher, null)).toEqual({ kind: "account-changed" });
		// The later page names the Account the first one answered for.
		expect(header(seen[1].init, "x-sync-account")).toBe("acct-a");
	});

	it("takes a pull that names no Account for an error, not another Account (Gate L4)", async () => {
		for (const account of [undefined, "", 7]) {
			const { fetcher } = recorder(() =>
				Response.json(page(account, false, "g.1")),
			);
			expect(await pullAll(fetcher, null)).toMatchObject({
				kind: "error",
				error: "no_account",
			});
		}
	});

	it("tell an old app apart from an Account without Plus", async () => {
		const old = recorder(() =>
			Response.json({ error: "protocol_unsupported" }, { status: 426 }),
		);
		// Only an update helps: "Update Speeedy to keep syncing" (ticket 56).
		expect(await pullSync(old.fetcher, null)).toEqual({ kind: "update" });
		const lapsed = recorder(() =>
			Response.json({ error: "plus_inactive" }, { status: 403 }),
		);
		expect(await pullSync(lapsed.fetcher, null)).toEqual({ kind: "not-plus" });
	});
});

describe("Sync consent", () => {
	it("reads whether Sync may run and the Account's answer, and nothing from a broken answer", async () => {
		for (const [body, status, expected] of [
			[
				{ sync: true, consent: "on", account: "a1" },
				200,
				{ sync: true, consent: "on", account: "a1" },
			],
			[
				{ sync: true, consent: "off", account: "a1" },
				200,
				{ sync: true, consent: "off", account: "a1" },
			],
			[
				{ sync: true, consent: null, account: "a1" },
				200,
				{ sync: true, consent: null, account: "a1" },
			],
			[
				{ sync: false, consent: null, account: "a1" },
				200,
				{ sync: false, consent: null, account: "a1" },
			],
			[{ sync: true, consent: "maybe", account: "a1" }, 200, "failed"],
			[{ consent: "on", account: "a1" }, 200, "failed"],
			// Without the Account it is for, a device could not keep two Accounts apart.
			[{ sync: true, consent: "on" }, 200, "failed"],
			[{}, 401, "signed-out"],
			[{}, 500, "failed"],
		] as const) {
			const { seen, fetcher } = recorder(() => Response.json(body, { status }));
			expect(await readConsent(fetcher)).toEqual(expected);
			expect(seen[0].path).toBe("/api/sync/consent");
		}
		const offline = (async () => {
			throw new TypeError("offline");
		}) as unknown as typeof fetch;
		expect(await readConsent(offline)).toBe("failed");
	});

	it("saves an answer as JSON", async () => {
		const { seen, fetcher } = recorder(() => Response.json({ consent: "on" }));
		expect(await saveConsent(fetcher, "on", "acct-1")).toBe(true);
		expect(seen[0].init.method).toBe("POST");
		// The Account whose screen it was answered on: the Worker refuses any other (N4).
		expect(header(seen[0].init, "x-sync-account")).toBe("acct-1");
		expect(header(seen[0].init, "content-type")).toBe("application/json");
		expect(JSON.parse(String(seen[0].init.body))).toEqual({ consent: "on" });
		const refused = recorder(() => Response.json({}, { status: 401 }));
		expect(await saveConsent(refused.fetcher, "off", "acct-1")).toBe(false);
	});
});

describe("the gate Sync starts behind", () => {
	it("is on only for a signed-in Account with Sync in its plan that agreed", async () => {
		const { readGate } = await import("../src/lib/sync/instance.ts");
		for (const [status, body, gate, account] of [
			[200, { sync: true, consent: "on", account: "a1" }, "on", "a1"],
			[200, { sync: true, consent: null, account: "a1" }, "ask", "a1"],
			[200, { sync: true, consent: "off", account: "a1" }, "off", "a1"],
			[200, { sync: false, consent: "on", account: "a1" }, "off", "a1"],
			[200, { sync: false, consent: null, account: "a1" }, "off", "a1"],
			[401, { error: "signed_out" }, "off", null],
			// It cannot tell who is signed in: the device keeps the Account it last knew.
			[500, {}, "off", undefined],
		] as const) {
			const { fetcher } = recorder(() => Response.json(body, { status }));
			const reading = await readGate(fetcher);
			expect(reading.gate, JSON.stringify(body)).toBe(gate);
			expect(reading.account, JSON.stringify(body)).toBe(account);
		}
	});
});

// Security review of ticket 55, M4: a history read in part must never look like all of it.
describe("a history of more than one page", () => {
	const doc = (id: string, at = 0) => ({ id, positionChangedAt: at });
	const paged = (pages: Record<string, unknown>[]) => {
		const queue = [...pages];
		return recorder(() =>
			Response.json({
				generation: "g",
				documents: [],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
				reset: false,
				usedBytes: 0,
				account: "acct-a",
				cursor: "g.1",
				hasMore: queue.length > 1,
				...(queue.length > 1 ? queue.shift() : queue[0]),
			}),
		);
	};

	it("is an error while the account still has more than was read", async () => {
		const { fetcher } = paged([{ hasMore: true }]);
		expect(await pullAll(fetcher, null, 3)).toMatchObject({
			kind: "error",
			error: "incomplete",
		});
	});

	it("is read past the twentieth page", async () => {
		const { fetcher, seen } = paged(
			Array.from({ length: 30 }, (_, n) => ({ documents: [doc(`d${n}`)] })),
		);
		const state = await pullAll(fetcher, null);
		expect(seen).toHaveLength(30);
		expect(state).toMatchObject({ hasMore: false });
	});

	it("keeps the later copy of a record that changed while the pages were read", async () => {
		const { fetcher } = paged([
			{ documents: [doc("moved", 1), doc("deleted")] },
			{ documents: [doc("moved", 2)], tombstones: [{ id: "deleted" }] },
		]);
		expect(await pullAll(fetcher, null)).toMatchObject({
			documents: [doc("moved", 2)],
			tombstones: [{ id: "deleted" }],
		});
	});

	it("is an error when the server copy was wiped between two pages", async () => {
		const { fetcher } = paged([
			{ documents: [doc("old")] },
			{ generation: "g-new", reset: true },
		]);
		expect(await pullAll(fetcher, null)).toMatchObject({
			kind: "error",
			error: "wiped",
		});
	});
});
