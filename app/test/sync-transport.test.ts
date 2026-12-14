import { describe, expect, it } from "vitest";
import {
	pullSync,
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

	it("upload a document's text as JSON", async () => {
		const { seen, fetcher } = recorder(() => Response.json({ ok: true }));
		const text = JSON.stringify({ version: 1, blocks: [] });
		expect(await uploadText(fetcher, "doc-1", text)).toBe(true);
		expect(seen[0].path).toBe("/api/sync/documents/doc-1");
		expect(seen[0].init.method).toBe("PUT");
		expect(header(seen[0].init, "content-type")).toBe("application/json");
		expect(header(seen[0].init, "x-sync-protocol")).toBe(String(SYNC_PROTOCOL));
		expect(seen[0].init.body).toBe(text);
	});

	it("tell an old app apart from an Account without Plus", async () => {
		const old = recorder(() =>
			Response.json({ error: "protocol_unsupported" }, { status: 426 }),
		);
		expect(await pullSync(old.fetcher, null)).toEqual({
			kind: "error",
			status: 426,
			error: "protocol_unsupported",
		});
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
		expect(await saveConsent(fetcher, "on")).toBe(true);
		expect(seen[0].init.method).toBe("POST");
		expect(header(seen[0].init, "content-type")).toBe("application/json");
		expect(JSON.parse(String(seen[0].init.body))).toEqual({ consent: "on" });
		const refused = recorder(() => Response.json({}, { status: 401 }));
		expect(await saveConsent(refused.fetcher, "off")).toBe(false);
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
