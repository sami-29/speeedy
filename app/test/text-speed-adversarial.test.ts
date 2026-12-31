import { hashDocument, isTextSpeedTime } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { createBackup } from "../src/lib/backup/create.ts";
import { restoreBackup } from "../src/lib/backup/restore.ts";
import {
	pendingSpeedKey,
	recoverPendingSpeeds,
} from "../src/lib/library/text-speed-saver.ts";
import { clock, memoryStorage, text, useFleet } from "./text-speed-fleet.ts";

// Attacks on a text's own speed in Sync and backups (ticket 143, gate:adversarial). Expected
// values come from the ticket and the spec: the later change wins in either order, an app from
// before Text Speeds never loses a speed it did not know, a text kept on this device only sends
// nothing, and every time and speed the app keeps must be one the account and the backup
// reader accept (a whole millisecond from 1 to 8.64e15; a whole speed from 100 to 1600).

const fleet = useFleet();

const TEXT = text("A text with a speed of its own.");
const OTHER = text("Another text, for company.");
let hash = "";
let otherHash = "";

async function hashes() {
	hash = await hashDocument(TEXT);
	otherHash = await hashDocument(OTHER);
}

/** `count` devices that all hold one synced text. The first added it. */
async function holding(count: number, older: number[] = []) {
	await hashes();
	const devices = Array.from({ length: count }, (_, at) =>
		fleet.device({ older: older.includes(at) }),
	);
	for (const each of devices) await each.store.setSignedIn("acct-1", 1);
	await devices[0]?.store.addDocument({
		document: TEXT,
		title: "Kept",
		language: "en",
	});
	clock.now += 60_000;
	for (const each of devices) await each.sync();
	for (const each of devices) await each.sync();
	for (const each of devices)
		expect(await each.store.list(), "every device holds the text").toHaveLength(
			1,
		);
	return devices;
}

const idOf = async (device: {
	metaOf(hash: string): Promise<{ id: string } | undefined>;
}) => {
	const meta = await device.metaOf(hash);
	if (!meta) throw new Error("no text");
	return meta.id;
};

const permutations = <T>(items: T[]): T[][] =>
	items.length <= 1
		? [items]
		: items.flatMap((each, at) =>
				permutations([...items.slice(0, at), ...items.slice(at + 1)]).map(
					(rest) => [each, ...rest],
				),
			);

describe("three devices that change a text's speed at the same millisecond", () => {
	it("settle on one speed in every order of syncing, and stay there", async () => {
		await hashes();
		for (const order of permutations([0, 1, 2])) {
			fleet.reset();
			const devices = await holding(3);
			clock.now += 10_000;
			// One millisecond, three different speeds; the last device clears nothing, it sets.
			const speeds = [300, 600, 450];
			for (const [at, each] of devices.entries())
				await each.store.setTextSpeed(await idOf(each), speeds[at] as number);
			for (let round = 0; round < 3; round++)
				for (const at of order)
					await (devices[at] as (typeof devices)[0]).sync();
			const seen = await Promise.all(devices.map((each) => each.speedOf(hash)));
			expect(new Set(seen).size, `order ${order.join()}: ${seen.join()}`).toBe(
				1,
			);
			expect(speeds).toContain(seen[0]);
			const times = await Promise.all(
				devices.map(async (each) => (await each.metaOf(hash))?.wpmChangedAt),
			);
			expect(new Set(times).size, `times ${times.join()}`).toBe(1);
			// A further round changes nothing anywhere.
			const before = JSON.stringify(fleet.account.state.documents);
			for (const each of devices) await each.sync();
			expect(JSON.stringify(fleet.account.state.documents)).toBe(before);
		}
	});

	it("settle on one speed when one of them clears it at the same millisecond", async () => {
		await hashes();
		for (const order of permutations([0, 1, 2])) {
			fleet.reset();
			const devices = await holding(3);
			clock.now += 10_000;
			await (devices[0] as (typeof devices)[0]).store.setTextSpeed(
				await idOf(devices[0] as (typeof devices)[0]),
				450,
			);
			for (const each of devices) await each.sync();
			clock.now += 10_000;
			const [a, b, c] = devices as [
				(typeof devices)[0],
				(typeof devices)[0],
				(typeof devices)[0],
			];
			await a.store.setTextSpeed(await idOf(a), null);
			await b.store.setTextSpeed(await idOf(b), 600);
			await c.store.setTextSpeed(await idOf(c), 300);
			for (let round = 0; round < 3; round++)
				for (const at of order)
					await (devices[at] as (typeof devices)[0]).sync();
			const seen = await Promise.all(devices.map((each) => each.speedOf(hash)));
			expect(new Set(seen).size, `order ${order.join()}: ${seen.join()}`).toBe(
				1,
			);
		}
	});
});

describe("clear, set and clear again across two devices and an older app", () => {
	it("ends on the last change in time, and the older app never brings an earlier speed back", async () => {
		const [laptop, phone, oldie] = (await holding(3, [2])) as [
			Awaited<ReturnType<typeof holding>>[0],
			Awaited<ReturnType<typeof holding>>[0],
			Awaited<ReturnType<typeof holding>>[0],
		];
		const set = async (device: typeof laptop, wpm: number | null) => {
			clock.now += 1_000;
			await device.store.setTextSpeed(await idOf(device), wpm);
		};
		await set(laptop, 450);
		await laptop.sync();
		await oldie.sync();
		// The older app renames the text in between, and syncs on.
		clock.now += 1_000;
		await oldie.store.rename(await idOf(oldie), "Renamed on the old app");
		await oldie.sync();
		await set(phone, null); // a clear that has an earlier set to beat
		await phone.sync();
		await oldie.sync();
		await set(laptop, 600);
		await laptop.sync();
		await oldie.sync();
		await set(phone, null);
		for (const each of [phone, oldie, laptop, oldie, phone, laptop])
			await each.sync();
		expect(await laptop.speedOf(hash)).toBeNull();
		expect(await phone.speedOf(hash)).toBeNull();
		expect(fleet.account.state.documents[0]).toMatchObject({
			wpm: null,
			title: "Renamed on the old app",
		});
		// The older app's own view has no speed to bring back.
		expect(await oldie.speedOf(hash)).toBeNull();
	});

	it("keeps the speed of a text the older app moves, renames and reads on every pass", async () => {
		const [laptop, oldie] = (await holding(2, [1])) as [
			Awaited<ReturnType<typeof holding>>[0],
			Awaited<ReturnType<typeof holding>>[0],
		];
		clock.now += 1_000;
		await laptop.store.setTextSpeed(await idOf(laptop), 777);
		await laptop.sync();
		for (let pass = 0; pass < 20; pass++) {
			clock.now += 1_000;
			await oldie.store.rename(await idOf(oldie), `Name ${pass}`);
			await oldie.sync();
		}
		await laptop.sync();
		expect(fleet.account.state.documents[0]).toMatchObject({ wpm: 777 });
		expect(await laptop.speedOf(hash)).toBe(777);
	});
});

describe("an older app and a new one in a loop", () => {
	/** `count` texts, each with a speed, on a new device and an older one. */
	async function crowded(count: number) {
		const laptop = fleet.device();
		const oldie = fleet.device({ older: true });
		await laptop.store.setSignedIn("acct-1", 1);
		await oldie.store.setSignedIn("acct-1", 1);
		for (let each = 0; each < count; each++)
			await laptop.store.addDocument({
				document: text(`Text number ${each} with its own words`),
				title: `Text ${each}`,
				language: "en",
			});
		clock.now += 60_000;
		await laptop.sync();
		await oldie.sync();
		clock.now += 1_000;
		for (const meta of await laptop.store.list())
			await laptop.store.setTextSpeed(
				meta.id,
				200 + (meta.title.length % 50) * 10,
			);
		await laptop.sync();
		return { laptop, oldie };
	}

	for (const count of [1, 200]) {
		it(`stops pushing and changes nothing on the server after the first passes, with ${count} text${count === 1 ? "" : "s"}`, async () => {
			const { laptop, oldie } = await crowded(count);
			await oldie.sync();
			await oldie.sync();
			const requests = fleet.account.calls.length;
			const pushed = fleet.pushes().length;
			const documentsBefore = JSON.stringify(fleet.account.state.documents);
			for (let pass = 0; pass < 20; pass++) {
				await oldie.sync();
				await laptop.sync();
			}
			const recordsPushed = fleet
				.pushes()
				.slice(pushed)
				.reduce((all, each) => all + (each.body?.documents.length ?? 0), 0);
			expect(recordsPushed, "records pushed in 20 loops").toBe(0);
			expect(JSON.stringify(fleet.account.state.documents)).toBe(
				documentsBefore,
			);
			// Each pass is one pull and one push (an empty one for its cursor), per device.
			expect(
				fleet.account.calls.length - requests,
				"requests in 20 loops",
			).toBeLessThanOrEqual(20 * 2 * 2 + 2);
			// Every speed is still on the server.
			expect(
				fleet.account.state.documents.filter(
					(each) => typeof each.wpm === "number",
				),
			).toHaveLength(count);
		}, 120_000);
	}
});

describe("the largest change time", () => {
	const LATEST = 8.64e15;

	/** A synced text whose time is the largest the account takes, and a second text beside it. */
	async function atTheLimit() {
		await hashes();
		const laptop = fleet.device();
		const phone = fleet.device();
		for (const each of [laptop, phone])
			await each.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "Held",
			language: "en",
		});
		await laptop.store.addDocument({
			document: OTHER,
			title: "Beside",
			language: "en",
		});
		clock.now += 60_000;
		await laptop.sync();
		await phone.sync();
		// A device whose clock reads the latest time a Date can hold sets the speed.
		clock.now = LATEST;
		await phone.store.setTextSpeed(await idOf(phone), 300);
		clock.now = 200_000;
		await phone.sync();
		await laptop.sync();
		expect((await laptop.metaOf(hash))?.wpmChangedAt).toBe(LATEST);
		return { laptop, phone };
	}

	it("lets the reader change the speed again, with a time Sync still takes", async () => {
		const { laptop } = await atTheLimit();
		const set = await laptop.store.setTextSpeed(await idOf(laptop), 450);
		expect(set.wpmChangedAt, `held + 1 = ${LATEST + 1}`).toSatisfy(
			isTextSpeedTime,
		);
	});

	it("still pushes that text, and the others, after the reader changes the speed", async () => {
		const { laptop, phone } = await atTheLimit();
		clock.now += 1_000;
		await laptop.store.setTextSpeed(await idOf(laptop), 450);
		await laptop.store.rename(
			await idOf({ metaOf: (h) => laptop.metaOf(h) }),
			"Renamed here",
		);
		const beside = await laptop.metaOf(otherHash);
		await laptop.store.rename(beside?.id ?? "", "Beside, renamed");
		const outcome = await laptop.sync();
		expect(outcome.refused, "records the account refused").toBe(0);
		await phone.sync();
		expect(await phone.speedOf(hash)).toBe(450);
		expect((await phone.metaOf(hash))?.title).toBe("Renamed here");
		expect((await phone.metaOf(otherHash))?.title).toBe("Beside, renamed");
	});

	it("does not let one refused record cost an extra request on every pass (a text that cannot sync)", async () => {
		const { laptop } = await atTheLimit();
		clock.now += 1_000;
		await laptop.store.setTextSpeed(await idOf(laptop), 450);
		await laptop.sync();
		const before = fleet.account.calls.length;
		await laptop.sync();
		// One pull and one push, or two pushes when the pass sends a record; never a search.
		expect(fleet.account.calls.length - before).toBeLessThanOrEqual(3);
	});
});

describe("a device that already holds a time the account refuses", () => {
	for (const bad of [8.64e15 + 1, 1234.567, 1e300]) {
		it(`brings it down on its next pass, and the speed reaches the other device, at ${bad}`, async () => {
			await hashes();
			const laptop = fleet.device();
			const phone = fleet.device();
			for (const each of [laptop, phone])
				await each.store.setSignedIn("acct-1", 1);
			await laptop.store.addDocument({
				document: TEXT,
				title: "Held",
				language: "en",
			});
			await laptop.store.addDocument({
				document: OTHER,
				title: "Beside",
				language: "en",
			});
			clock.now += 60_000;
			await laptop.sync();
			await phone.sync();
			const held = await laptop.metaOf(hash);
			await laptop.plant({ ...held, wpm: 640, wpmChangedAt: bad });
			const beside = await laptop.metaOf(otherHash);
			await laptop.store.rename(beside?.id ?? "", "Beside, renamed");
			clock.now += 1_000;
			const outcome = await laptop.sync();
			expect(outcome.refused, "records the account refused").toBe(0);
			const healed = (await laptop.metaOf(hash))?.wpmChangedAt;
			expect(healed).toSatisfy(isTextSpeedTime);
			expect(healed).toBeLessThanOrEqual(clock.now);
			await phone.sync();
			expect(await phone.speedOf(hash)).toBe(640);
			expect((await phone.metaOf(otherHash))?.title).toBe("Beside, renamed");
			// And a later change on the other device still wins over it.
			clock.now += 1_000;
			await phone.store.setTextSpeed(await idOf(phone), 320);
			await phone.sync();
			await laptop.sync();
			expect(await laptop.speedOf(hash)).toBe(320);
		});
	}

	it("leaves a record the account would refuse out of the push, and the rest still goes", async () => {
		await hashes();
		const laptop = fleet.device();
		const phone = fleet.device();
		for (const each of [laptop, phone])
			await each.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "Held",
			language: "en",
		});
		await laptop.store.addDocument({
			document: OTHER,
			title: "Beside",
			language: "en",
		});
		clock.now += 60_000;
		await laptop.sync();
		await phone.sync();
		// A later read with a progress past the end: a record no account takes.
		const held = await laptop.metaOf(hash);
		await laptop.plant({
			...held,
			progress: 1.5,
			positionChangedAt: clock.now + 500,
		});
		const beside = await laptop.metaOf(otherHash);
		await laptop.store.rename(beside?.id ?? "", "Beside, renamed");
		clock.now += 1_000;
		await laptop.sync();
		await phone.sync();
		expect((await phone.metaOf(otherHash))?.title).toBe("Beside, renamed");
		expect((await phone.metaOf(hash))?.progress).toBe(0);
	});
});

describe("a device clock at 0, negative, or with a fraction of a millisecond", () => {
	for (const reading of [0, -5, -1e12, 0.5, 1234.567, 1e-9]) {
		it(`keeps a time the account takes, and the speed syncs, at a clock of ${reading}`, async () => {
			await hashes();
			let now = clock.now;
			const here = fleet.device({ now: () => now });
			const there = fleet.device();
			await here.store.setSignedIn("acct-1", 1);
			await there.store.setSignedIn("acct-1", 1);
			await here.store.addDocument({
				document: TEXT,
				title: "Clock",
				language: "en",
			});
			clock.now += 60_000;
			now = clock.now;
			await here.sync();
			await there.sync();
			expect(
				await there.speedOf(hash),
				"the other device holds the text",
			).toBeNull();
			// The clock of this device goes wrong after the text is shared.
			now = reading;
			const set = await here.store.setTextSpeed(await idOf(here), 450);
			expect(set.wpmChangedAt, `time kept at ${reading}`).toSatisfy(
				isTextSpeedTime,
			);
			const outcome = await here.sync();
			expect(outcome.refused, "refused").toBe(0);
			await there.sync();
			expect(await there.speedOf(hash)).toBe(450);
		});
	}

	it("never lets a change the reader makes lose to the one before it, at a clock of 0 or below", async () => {
		await hashes();
		const here = fleet.device({ now: () => -100 });
		await here.store.addDocument({
			document: TEXT,
			title: "Clock",
			language: "en",
		});
		const id = await idOf(here);
		for (const wpm of [300, 400, 500, null, 600]) {
			const before = (await here.metaOf(hash))?.wpmChangedAt ?? 0;
			const meta = await here.store.setTextSpeed(id, wpm);
			expect(meta.wpmChangedAt ?? 0).toBeGreaterThan(before);
		}
	});
});

describe("a speed waiting to be saved", () => {
	const waiting = (
		id: string,
		wpm: number | null,
		at: number,
		contentHash?: string,
	) =>
		memoryStorage({
			// One key per text.
			[pendingSpeedKey(id)]: JSON.stringify({
				wpm,
				at,
				...(contentHash === undefined ? {} : { contentHash }),
			}),
		});

	it("lands on the text a merge moved to a new id, and syncs from there", async () => {
		await hashes();
		const laptop = fleet.device();
		const phone = fleet.device();
		await laptop.store.setSignedIn("acct-1", 1);
		await phone.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		await phone.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		const was = await idOf(phone);
		clock.now += 60_000;
		await laptop.sync();
		// The reader moved the slider on the phone, and the page went away before the write.
		const storage = waiting(was, 350, clock.now - 1_000, hash);
		await phone.sync(); // the text moves to the laptop's id
		expect(await idOf(phone)).not.toBe(was);
		await recoverPendingSpeeds(storage, phone.store);
		expect(await phone.speedOf(hash)).toBe(350);
		expect(storage.getItem(pendingSpeedKey(was))).toBeNull();
		await phone.sync();
		await laptop.sync();
		expect(await laptop.speedOf(hash)).toBe(350);
	});

	it("loses to a later change another device made meanwhile, on both devices", async () => {
		await hashes();
		const laptop = fleet.device();
		const phone = fleet.device();
		await laptop.store.setSignedIn("acct-1", 1);
		await phone.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		await phone.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		const was = await idOf(phone);
		const readerSet = clock.now + 10;
		clock.now += 60_000;
		await laptop.store.setTextSpeed(await idOf(laptop), 900);
		await laptop.sync();
		await phone.sync();
		await recoverPendingSpeeds(waiting(was, 350, readerSet, hash), phone.store);
		await phone.sync();
		await laptop.sync();
		expect(await phone.speedOf(hash)).toBe(900);
		expect(await laptop.speedOf(hash)).toBe(900);
	});

	it("wins over an earlier change another device made, on both devices", async () => {
		await hashes();
		const laptop = fleet.device();
		const phone = fleet.device();
		await laptop.store.setSignedIn("acct-1", 1);
		await phone.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		await phone.store.addDocument({
			document: TEXT,
			title: "Same",
			language: "en",
		});
		const was = await idOf(phone);
		await laptop.store.setTextSpeed(await idOf(laptop), 900);
		clock.now += 60_000;
		await laptop.sync();
		await phone.sync();
		await recoverPendingSpeeds(waiting(was, 350, clock.now, hash), phone.store);
		await phone.sync();
		await laptop.sync();
		expect(await phone.speedOf(hash)).toBe(350);
		expect(await laptop.speedOf(hash)).toBe(350);
	});

	for (const at of [1e300, 8.64e15 + 1, 0.5, 1234.5, Number.MAX_SAFE_INTEGER]) {
		it(`never keeps a time the account refuses, from a waiting speed set at ${at}`, async () => {
			await hashes();
			const here = fleet.device();
			await here.store.addDocument({
				document: TEXT,
				title: "Waiting",
				language: "en",
			});
			const id = await idOf(here);
			await recoverPendingSpeeds(waiting(id, 350, at, hash), here.store);
			const kept = (await here.metaOf(hash))?.wpmChangedAt;
			if (kept !== undefined)
				expect(kept, `kept ${kept}`).toSatisfy(isTextSpeedTime);
		});
	}
});

describe("a delete on one device while the speed changes on the other", () => {
	it("keeps the later speed when the delete is undone before it left the device", async () => {
		const [laptop, phone] = await holding(2);
		const gone = await (
			laptop as NonNullable<typeof laptop>
		).store.deleteDocument(await idOf(laptop as NonNullable<typeof laptop>));
		clock.now += 1_000;
		await (phone as NonNullable<typeof phone>).store.setTextSpeed(
			await idOf(phone as NonNullable<typeof phone>),
			700,
		);
		await (phone as NonNullable<typeof phone>).sync();
		clock.now += 1_000;
		expect(
			await (laptop as NonNullable<typeof laptop>).store.restoreDocument(gone),
		).toBe(true);
		for (const each of [laptop, phone, laptop, phone] as NonNullable<
			typeof laptop
		>[])
			await each.sync();
		expect(await (laptop as NonNullable<typeof laptop>).speedOf(hash)).toBe(
			700,
		);
		expect(await (phone as NonNullable<typeof phone>).speedOf(hash)).toBe(700);
	});

	it("brings the text back on both devices, with one speed, when the delete went up first", async () => {
		const [laptop, phone] = (await holding(2)) as NonNullable<
			Awaited<ReturnType<typeof holding>>[0]
		>[];
		clock.now += 1_000;
		await (laptop as NonNullable<typeof laptop>).store.setTextSpeed(
			await idOf(laptop as NonNullable<typeof laptop>),
			300,
		);
		await (laptop as NonNullable<typeof laptop>).sync();
		await (phone as NonNullable<typeof phone>).sync();
		const gone = await (
			laptop as NonNullable<typeof laptop>
		).store.deleteDocument(await idOf(laptop as NonNullable<typeof laptop>));
		await (laptop as NonNullable<typeof laptop>).sync({ sendHeld: true });
		clock.now += 1_000;
		// The phone still holds the text and changes the speed before it hears of the delete.
		await (phone as NonNullable<typeof phone>).store.setTextSpeed(
			await idOf(phone as NonNullable<typeof phone>),
			700,
		);
		await (phone as NonNullable<typeof phone>).sync();
		clock.now += 1_000;
		expect(
			await (laptop as NonNullable<typeof laptop>).store.restoreDocument(gone),
		).toBe(true);
		for (const each of [laptop, phone, laptop, phone, laptop] as NonNullable<
			typeof laptop
		>[])
			await each.sync();
		const here = await (laptop as NonNullable<typeof laptop>).speedOf(hash);
		const there = await (phone as NonNullable<typeof phone>).speedOf(hash);
		expect(here, "laptop holds the text").not.toBeUndefined();
		expect(there, "phone holds the text").not.toBeUndefined();
		expect(there).toBe(here);
		expect([300, 700]).toContain(here);
		expect(fleet.account.state.documents).toHaveLength(1);
	});
});

describe("a text kept on this device only, turned on and off for Sync with a speed set in between", () => {
	it("sends the speed set while it was private only once it is shared again", async () => {
		const [laptop, phone] = (await holding(2)) as NonNullable<
			Awaited<ReturnType<typeof holding>>[0]
		>[];
		const here = laptop as NonNullable<typeof laptop>;
		const there = phone as NonNullable<typeof phone>;
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), 450);
		await here.sync();
		await there.sync();
		clock.now += 1_000;
		await here.store.setDeviceOnly(await idOf(here), true);
		await here.sync();
		const callsBefore = fleet.account.calls.length;
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), 633);
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), null);
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), 877);
		await here.sync({ sendHeld: true });
		await there.sync();
		const during = JSON.stringify(fleet.account.calls.slice(callsBefore));
		expect(during).not.toContain("633");
		expect(during).not.toContain("877");
		expect(
			await there.speedOf(hash),
			"the other device lost the text",
		).toBeUndefined();
		expect(fleet.account.state.documents).toEqual([]);
		clock.now += 1_000;
		await here.store.setDeviceOnly(await idOf(here), false);
		for (const each of [here, there, here, there]) await each.sync();
		expect(await here.speedOf(hash)).toBe(877);
		expect(await there.speedOf(hash)).toBe(877);
		expect(fleet.account.state.documents[0]).toMatchObject({ wpm: 877 });
	});

	it("does not bring back the speed the account held before it was made private", async () => {
		const [laptop, phone] = (await holding(2)) as NonNullable<
			Awaited<ReturnType<typeof holding>>[0]
		>[];
		const here = laptop as NonNullable<typeof laptop>;
		const there = phone as NonNullable<typeof phone>;
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), 450);
		await here.sync();
		await there.sync();
		clock.now += 1_000;
		await here.store.setDeviceOnly(await idOf(here), true);
		await here.sync();
		await there.sync();
		clock.now += 1_000;
		await here.store.setTextSpeed(await idOf(here), null);
		clock.now += 1_000;
		await here.store.setDeviceOnly(await idOf(here), false);
		for (const each of [here, there, here, there]) await each.sync();
		expect(await here.speedOf(hash)).toBeNull();
		expect(await there.speedOf(hash)).toBeNull();
	});
});

describe("a backup and the speed already here", () => {
	async function oneText(speed: number | null | undefined, at: number) {
		await hashes();
		const device = fleet.device();
		await device.store.addDocument({
			document: TEXT,
			title: "Backed up",
			language: "en",
		});
		if (speed !== undefined) {
			clock.now = at;
			await device.store.setTextSpeed(await idOf(device), speed);
		}
		return device;
	}
	const backupOf = async (device: Awaited<ReturnType<typeof oneText>>) =>
		(await createBackup(device.store, { now: () => clock.now })).blob.text();

	it("changes nothing when the same file is restored twice", async () => {
		const source = await oneText(450, 5_000);
		const file = await backupOf(source);
		const target = fleet.device();
		expect((await restoreBackup(target.store, file)).ok).toBe(true);
		const first = await target.metaOf(hash);
		const again = await restoreBackup(target.store, file);
		expect(again.ok).toBe(true);
		expect(await target.metaOf(hash)).toEqual(first);
		expect(first).toMatchObject({ wpm: 450, wpmChangedAt: 5_000 });
		// The restored copy is the file's, so restoring the file over its own source changes nothing.
		const before = await source.metaOf(hash);
		await restoreBackup(source.store, file);
		expect(await source.metaOf(hash)).toEqual(before);
	});

	it("never lets an older backup beat a newer speed", async () => {
		const source = await oneText(450, 5_000);
		const older = await backupOf(source);
		const target = await oneText(600, 9_000);
		await restoreBackup(target.store, older);
		expect(await target.metaOf(hash)).toMatchObject({
			wpm: 600,
			wpmChangedAt: 9_000,
		});
		// And a newer backup beats an older speed.
		const newer = await oneText(800, 20_000);
		await restoreBackup(target.store, await backupOf(newer));
		expect(await target.metaOf(hash)).toMatchObject({
			wpm: 800,
			wpmChangedAt: 20_000,
		});
	});

	it("never lets an older backup bring back a speed that was cleared later", async () => {
		const source = await oneText(450, 5_000);
		const older = await backupOf(source);
		const target = await oneText(600, 6_000);
		clock.now = 9_000;
		await target.store.setTextSpeed(await idOf(target), null);
		await restoreBackup(target.store, older);
		expect(await target.metaOf(hash)).toMatchObject({
			wpm: null,
			wpmChangedAt: 9_000,
		});
	});

	it("keeps a speed over a backup that never had one", async () => {
		const plain = await oneText(undefined, 0);
		const file = await backupOf(plain);
		const target = await oneText(600, 6_000);
		await restoreBackup(target.store, file);
		expect(await target.metaOf(hash)).toMatchObject({
			wpm: 600,
			wpmChangedAt: 6_000,
		});
	});

	it("leaves the reader able to change a speed a file carried at the latest time", async () => {
		const source = await oneText(450, 5_000);
		const file = JSON.parse(await backupOf(source));
		file.documents[0].wpmChangedAt = 8.64e15;
		const target = fleet.device();
		expect((await restoreBackup(target.store, JSON.stringify(file))).ok).toBe(
			true,
		);
		const set = await target.store.setTextSpeed(await idOf(target), 700);
		expect(set.wpmChangedAt).toSatisfy(isTextSpeedTime);
	});

	it("refuses a file whose speed is half a pair and changes nothing", async () => {
		const source = await oneText(450, 5_000);
		const file = JSON.parse(await backupOf(source));
		delete file.documents[0].wpmChangedAt;
		const target = await oneText(600, 6_000);
		const result = await restoreBackup(target.store, JSON.stringify(file));
		expect(result.ok).toBe(false);
		expect(await target.metaOf(hash)).toMatchObject({
			wpm: 600,
			wpmChangedAt: 6_000,
		});
	});
});
