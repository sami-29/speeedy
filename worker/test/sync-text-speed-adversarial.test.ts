import { env } from "cloudflare:workers";
import { type Document, hashDocument } from "@speeedy/contracts";
import { canonicalJson } from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import { call, NOW, signIn, UNLIMITED, useSyncHarness } from "./sync-harness";

// Attacks on a text's own speed at the Worker (ticket 143, gate:adversarial). Expected values
// come from the ticket: the Worker accepts a record without the speed fields and leaves the stored
// speed as it is, refuses a speed or time not a number in range, and the later change wins in
// either order. The spec's range: a whole speed from 100 to 1600, a whole millisecond from 1 to
// 8.64e15.

useSyncHarness();

const json = { "content-type": "application/json" };
const LATEST = 8.64e15;

const sampleDoc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

type Row = Record<string, unknown>;

/** Plants live rows straight into D1, as a support helper: no validator stands between. */
async function plant(
	cookie: string,
	accountId: string,
	count: number,
	speed: (at: number) => { wpm: number | null; at: number } | null,
) {
	// A pull makes the account's sync row; rows with seq 0 would never be listed.
	expect((await call("/api/sync/pull", { cookie })).status).toBe(200);
	const ids: string[] = [];
	const statements = [];
	for (let at = 0; at < count; at++) {
		const id = `doc_${at}`;
		ids.push(id);
		const held = speed(at);
		statements.push(
			env.DB.prepare(
				`INSERT INTO sync_documents (
				   account_id, id, content_hash, language, title, title_changed_at,
				   language_override, language_override_changed_at,
				   pos_block, pos_offset, progress, position_changed_at,
				   wpm, wpm_changed_at, byte_size, status, announced_at, seq
				 ) VALUES (?1, ?2, ?3, 'en', ?4, ?5, NULL, 0, 0, 0, 0, ?5, ?6, ?7, 10, 'live', ?5, ?8)`,
			).bind(
				accountId,
				id,
				await hashDocument(sampleDoc(`Text number ${at} with its words`)),
				`Title ${at}`,
				NOW,
				held?.wpm ?? null,
				held?.at ?? 0,
				at + 1,
			),
		);
	}
	statements.push(
		env.DB.prepare(
			"UPDATE sync_accounts SET counter = ?2 WHERE account_id = ?1",
		).bind(accountId, count),
	);
	await env.DB.batch(statements);
	return ids;
}

const counterOf = async (accountId: string) =>
	(
		await env.DB.prepare(
			"SELECT counter FROM sync_accounts WHERE account_id = ?1",
		)
			.bind(accountId)
			.first<{ counter: number }>()
	)?.counter ?? -1;

async function pulled(cookie: string): Promise<Row[]> {
	const answer = await call("/api/sync/pull", { cookie });
	expect(answer.status).toBe(200);
	return ((await answer.json()) as { documents: Row[] }).documents;
}

const push = (cookie: string, documents: unknown[]) =>
	call("/api/sync/push", {
		method: "POST",
		cookie,
		bindings: UNLIMITED,
		headers: json,
		body: JSON.stringify({ documents }),
	});

const without = (record: Row) => {
	const { wpm: _wpm, wpmChangedAt: _at, ...rest } = record;
	return rest;
};

describe("an app from before Text Speeds, in a loop with the account", () => {
	// What the older app does each pass: it pulls the account's records, merges them with its own
	// (which hold no speed, and whose merge keeps none), and pushes every record that differs
	// from the account's copy. The speed fields come back to it in the pull as extra keys that
	// its merge drops, so its result never equals the account's copy.
	async function loop(count: number) {
		const { cookie, accountId } = await signIn(
			`speed-loop-${count}@example.com`,
		);
		await plant(cookie, accountId, count, (at) => ({
			wpm: 200 + (at % 50) * 10,
			at: NOW,
		}));
		const counters: number[] = [];
		const pushes: number[] = [];
		for (let pass = 0; pass < 20; pass++) {
			const records = await pulled(cookie);
			const differing = records
				.map(without)
				.filter(
					(each) =>
						canonicalJson(each) !==
						canonicalJson(records.find((r) => r.id === each.id)),
				);
			let sent = 0;
			for (let at = 0; at < differing.length; at += 50) {
				const answer = await push(cookie, differing.slice(at, at + 50));
				expect(answer.status, `pass ${pass}`).toBe(200);
				sent++;
			}
			pushes.push(sent);
			counters.push(await counterOf(accountId));
		}
		return { cookie, accountId, counters, pushes };
	}

	for (const count of [1, 200]) {
		it(`leaves the account as it was after the first pass, with ${count} text${count === 1 ? "" : "s"} that have a speed`, async () => {
			const { counters, pushes, cookie } = await loop(count);
			const changes = counters.map(
				(each, at) => each - (counters[at - 1] ?? 0),
			);
			// The first pass may write; every later one must leave the account's cursor where it is.
			const later = changes.slice(1).reduce((all, each) => all + each, 0);
			// The speeds survive every loop, whatever else the older app does.
			const after = await pulled(cookie);
			expect(after.filter((each) => typeof each.wpm === "number")).toHaveLength(
				count,
			);
			expect(
				later,
				`server changes in passes 2 to 20: ${changes.slice(1).join()}; pushes per pass: ${pushes.join()}`,
			).toBe(0);
		}, 120_000);
	}
});

describe("a record's speed at the edges", () => {
	async function stored(email: string) {
		const { cookie, accountId } = await signIn(email);
		await plant(cookie, accountId, 1, () => ({ wpm: 450, at: NOW }));
		const [doc] = await pulled(cookie);
		return { cookie, accountId, doc: doc as Row };
	}

	it("takes the edges of both ranges, and reads them back exactly", async () => {
		for (const [wpm, at] of [
			[100, 1],
			[1600, LATEST],
			[null, LATEST],
			[null, 1],
		] as const) {
			const { cookie, doc } = await stored(
				`speed-edge-${wpm}-${at}@example.com`,
			);
			const answer = await push(cookie, [{ ...doc, wpm, wpmChangedAt: at }]);
			expect(answer.status, `${wpm} @ ${at}`).toBe(200);
			const [after] = await pulled(cookie);
			// Later than the stored NOW only when the time is: the time 1 loses to NOW.
			const expected = at > NOW ? { wpm, at } : { wpm: 450, at: NOW };
			expect({ wpm: after?.wpm, at: after?.wpmChangedAt }).toEqual(expected);
		}
	});

	it("refuses the values beside the edges, and the odd ones, and changes nothing", async () => {
		const { cookie, doc } = await stored("speed-beside@example.com");
		const bad: [unknown, unknown][] = [
			[99, NOW + 1],
			[1601, NOW + 1],
			[100.5, NOW + 1],
			[450, 0],
			[450, -0],
			[450, LATEST + 1],
			[450, LATEST + 2],
			[450, 2 ** 53],
			[450, NOW + 0.5],
			[null, 0],
			[null, NOW + 0.001],
			["NaN", NOW + 1],
			["450", NOW + 1],
			[450, "NaN"],
			[Number.MAX_VALUE, NOW + 1],
			[450, Number.MAX_VALUE],
			[true, NOW + 1],
			[[450], NOW + 1],
			[{ valueOf: 450 }, NOW + 1],
		];
		for (const [wpm, wpmChangedAt] of bad) {
			const answer = await push(cookie, [
				{
					...doc,
					title: "Not landed",
					titleChangedAt: NOW + 10,
					wpm,
					wpmChangedAt,
				},
			]);
			expect(
				answer.status,
				`${JSON.stringify(wpm)} @ ${JSON.stringify(wpmChangedAt)}`,
			).toBe(400);
		}
		const [after] = await pulled(cookie);
		expect(after).toMatchObject({
			title: doc.title,
			wpm: 450,
			wpmChangedAt: NOW,
		});
	});

	it("refuses very long numbers sent as raw JSON text", async () => {
		const { cookie, doc } = await stored("speed-long@example.com");
		const base = JSON.stringify([{ ...doc, wpm: 0, wpmChangedAt: 0 }]);
		for (const fields of [
			`"wpm":1e400,"wpmChangedAt":${NOW + 1}`,
			`"wpm":${"9".repeat(400)},"wpmChangedAt":${NOW + 1}`,
			`"wpm":450,"wpmChangedAt":${"9".repeat(400)}`,
			`"wpm":450,"wpmChangedAt":9007199254740993`,
			`"wpm":450,"wpmChangedAt":-1e400`,
		]) {
			const body = `{"documents":${base.replace(/"wpm":0,"wpmChangedAt":0/, fields)}}`;
			const answer = await call("/api/sync/push", {
				method: "POST",
				cookie,
				bindings: UNLIMITED,
				headers: json,
				body,
			});
			expect(answer.status, fields).toBe(400);
		}
	});

	it("keeps what it holds when a record carries the speed of another text's change, in any order of three copies", async () => {
		const orders = [
			[0, 1, 2],
			[0, 2, 1],
			[1, 0, 2],
			[1, 2, 0],
			[2, 0, 1],
			[2, 1, 0],
		];
		const seen = new Set<string>();
		let account = 0;
		for (const order of orders) {
			const { cookie, accountId } = await signIn(
				`speed-tie-${account++}@example.com`,
			);
			await plant(cookie, accountId, 1, () => null);
			const [doc] = await pulled(cookie);
			const copies = [
				{ ...doc, wpm: 300, wpmChangedAt: NOW + 5 },
				{ ...doc, wpm: 600, wpmChangedAt: NOW + 5 },
				{ ...doc, wpm: null, wpmChangedAt: NOW + 5 },
			];
			for (const at of order)
				expect((await push(cookie, [copies[at]])).status).toBe(200);
			const [after] = await pulled(cookie);
			seen.add(JSON.stringify([after?.wpm, after?.wpmChangedAt]));
		}
		expect([...seen], "final speed by order of pushes").toHaveLength(1);
	});

	it("merges two copies of one text in one push, so the earlier never overwrites the later", async () => {
		const { cookie, doc } = await stored("speed-twice@example.com");
		for (const order of [
			[NOW + 2, NOW + 1],
			[NOW + 3, NOW + 4],
		]) {
			const copies = order.map((at) => ({
				...doc,
				wpm: 300 + (at - NOW) * 100,
				wpmChangedAt: at,
			}));
			expect((await push(cookie, copies)).status).toBe(200);
			const latest = Math.max(...order);
			const [after] = await pulled(cookie);
			expect({ wpm: after?.wpm, at: after?.wpmChangedAt }).toEqual({
				wpm: 300 + (latest - NOW) * 100,
				at: latest,
			});
		}
	});

	it("takes a record without the fields as a no-op for the speed, however many times it is sent", async () => {
		const { cookie, doc } = await stored("speed-noop@example.com");
		for (let at = 0; at < 20; at++) {
			const answer = await push(cookie, [
				{ ...without(doc), title: `Older ${at}`, titleChangedAt: NOW + at + 1 },
			]);
			expect(answer.status).toBe(200);
		}
		const [after] = await pulled(cookie);
		expect(after).toMatchObject({
			title: "Older 19",
			wpm: 450,
			wpmChangedAt: NOW,
		});
	});

	it("never lets a record under another text's hash change the speed of this one", async () => {
		const { cookie, doc } = await stored("speed-hash@example.com");
		const answer = await push(cookie, [
			{
				...doc,
				contentHash: "f".repeat(64),
				wpm: 1600,
				wpmChangedAt: NOW + 99,
			},
		]);
		expect(answer.status).toBe(200);
		const [after] = await pulled(cookie);
		expect(after).toMatchObject({ wpm: 450, wpmChangedAt: NOW });
	});
});
