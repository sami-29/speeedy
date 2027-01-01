import { hashDocument } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { clock, text, useFleet } from "./text-speed-fleet.ts";

// A change the reader makes while a Sync pass runs must survive the pass's own writes, which
// were merged from what the Library held before.

const fleet = useFleet();
const TEXT = text("First paragraph.", "Second paragraph.", "Third paragraph.");

describe("a change made while a pass runs", () => {
	it("keeps the later title, Position and speed made here, and sends them on the next pass", async () => {
		const hash = await hashDocument(TEXT);
		const laptop = fleet.device();
		const phone = fleet.device();
		for (const each of [laptop, phone])
			await each.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "First",
			language: "en",
		});
		clock.now += 60_000;
		await laptop.sync();
		await phone.sync();
		const idOn = async (device: typeof laptop) => {
			const meta = await device.metaOf(hash);
			if (!meta) throw new Error("no text");
			return meta.id;
		};

		// The phone changes all three, so the laptop's next pass has something to write.
		clock.now += 1_000;
		const onPhone = await idOn(phone);
		await phone.store.rename(onPhone, "From the phone");
		await phone.store.savePosition(onPhone, { block: 1, offset: 0 }, 0.4);
		await phone.store.setTextSpeed(onPhone, 300);
		await phone.sync();

		// While the laptop's pass is pushing, the reader there changes all three again.
		const onLaptop = await idOn(laptop);
		let changed = false;
		fleet.account.onCall(async (call) => {
			if (call.path !== "push" || changed) return;
			changed = true;
			clock.now += 1_000;
			await laptop.store.rename(onLaptop, "From the laptop");
			await laptop.store.savePosition(onLaptop, { block: 2, offset: 0 }, 0.8);
			await laptop.store.setTextSpeed(onLaptop, 500);
		});
		clock.now += 1_000;
		await laptop.sync();
		expect(changed, "the reader changed the text during the pass").toBe(true);
		fleet.account.onCall(() => undefined);

		const held = await laptop.metaOf(hash);
		expect(held?.title).toBe("From the laptop");
		expect(held?.position).toEqual({ block: 2, offset: 0 });
		expect(held?.wpm).toBe(500);

		clock.now += 1_000;
		await laptop.sync();
		await phone.sync();
		const there = await phone.metaOf(hash);
		expect(there?.title).toBe("From the laptop");
		expect(there?.position).toEqual({ block: 2, offset: 0 });
		expect(there?.wpm).toBe(500);
	});
});

describe("a text made signed out that the account also holds", () => {
	it("takes the account's copy when the reader keeps theirs on the device, and sends none of theirs", async () => {
		const hash = await hashDocument(TEXT);
		const laptop = fleet.device();
		await laptop.store.setSignedIn("acct-1", 1);
		await laptop.store.addDocument({
			document: TEXT,
			title: "The account's",
			language: "en",
		});
		const onLaptop = (await laptop.metaOf(hash))?.id as string;
		await laptop.store.savePosition(onLaptop, { block: 1, offset: 0 }, 0.4);
		await laptop.store.setTextSpeed(onLaptop, 300);
		// Past the hold a new text waits out before it goes up.
		clock.now += 60_000;
		await laptop.sync();

		// Later, someone signed out reads the same text on a device
		// another Account used before.
		clock.now += 60_000;
		const shared = fleet.device();
		await shared.store.addDocument({
			document: TEXT,
			title: "Made signed out",
			language: "en",
		});
		const onShared = (await shared.metaOf(hash))?.id as string;
		clock.now += 1_000;
		await shared.store.rename(onShared, "Changed signed out");
		await shared.store.savePosition(onShared, { block: 2, offset: 0 }, 0.8);
		await shared.store.setTextSpeed(onShared, 500);

		clock.now += 60_000;
		await shared.store.setSignedIn("acct-1", clock.now);
		await shared.sync({
			otherAccount: "acct-2",
			firstSyncAnswer: "keep",
		});
		clock.now += 1_000;
		await shared.sync({ otherAccount: "acct-2" });
		await laptop.sync();
		for (const device of [shared, laptop]) {
			const held = await device.metaOf(hash);
			expect(held?.title).toBe("The account's");
			expect(held?.position).toEqual({ block: 1, offset: 0 });
			expect(held?.wpm).toBe(300);
		}
	});
});
