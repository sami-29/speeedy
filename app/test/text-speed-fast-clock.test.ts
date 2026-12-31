import { hashDocument } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { createBackup } from "../src/lib/backup/create.ts";
import { restoreBackup } from "../src/lib/backup/restore.ts";
import { clock, text, useFleet } from "./text-speed-fleet.ts";

// A device whose clock runs fast stamps speed times ahead of everyone else's. Its texts must
// still sync, and a later change on a device with the right clock must still win: a change is
// always stamped after the time it replaces, however far ahead that time is.

const fleet = useFleet();
const DAY = 86_400_000;

const TEXT = text("First paragraph.", "Second paragraph.", "Third paragraph.");
const NEW = text("A text the fast phone adds itself.");

type Device = ReturnType<typeof fleet.device>;

const idOf = async (device: Device, hash: string) => {
	const meta = await device.metaOf(hash);
	if (!meta) throw new Error("no text");
	return meta.id;
};

const accountSpeedOf = (hash: string) =>
	fleet.account.state.documents.find((doc) => doc.contentHash === hash)?.wpm;

describe("a phone whose clock runs fast", () => {
	for (const days of [2, 400]) {
		it(`syncs its changes and new texts, and loses to a later change elsewhere, ${days} days fast`, async () => {
			const hash = await hashDocument(TEXT);
			const newHash = await hashDocument(NEW);
			const laptop = fleet.device();
			const phone = fleet.device({ now: () => clock.now + days * DAY });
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

			// On the phone: a speed, a title and a place on the shared text, and a new text with
			// a speed of its own.
			const onPhone = await idOf(phone, hash);
			await phone.store.setTextSpeed(onPhone, 300);
			await phone.store.rename(onPhone, "From the phone");
			await phone.store.savePosition(onPhone, { block: 2, offset: 0 }, 0.8);
			const added = await phone.store.addDocument({
				document: NEW,
				title: "New",
				language: "en",
			});
			await phone.store.setTextSpeed(added.meta.id, 500);
			clock.now += 60_000;
			const sent = await phone.sync();
			expect(sent.refused, "records the account refused").toBe(0);
			expect(accountSpeedOf(hash)).toBe(300);
			expect(accountSpeedOf(newHash)).toBe(500);

			await laptop.sync();
			const there = await laptop.metaOf(hash);
			expect(there?.wpm).toBe(300);
			expect(there?.title).toBe("From the phone");
			expect(there?.position).toEqual({ block: 2, offset: 0 });
			expect(await laptop.speedOf(newHash)).toBe(500);

			// The laptop, with the right clock, changes the speed afterwards: it wins everywhere.
			clock.now += 1_000;
			await laptop.store.setTextSpeed(await idOf(laptop, hash), 350);
			for (let pass = 0; pass < 6; pass++) {
				clock.now += 1_000;
				await laptop.sync();
				await phone.sync();
				expect(await laptop.speedOf(hash), `laptop, pass ${pass}`).toBe(350);
				expect(await phone.speedOf(hash), `phone, pass ${pass}`).toBe(350);
				expect(accountSpeedOf(hash), `account, pass ${pass}`).toBe(350);
			}
		});
	}
});

describe("a backup file whose speed time is the latest a Date can hold", () => {
	it("is brought down to now on restore, and two later changes both reach another device", async () => {
		const hash = await hashDocument(TEXT);
		const source = fleet.device();
		await source.store.addDocument({
			document: TEXT,
			title: "Backed up",
			language: "en",
		});
		await source.store.setTextSpeed(await idOf(source, hash), 450);
		const file = JSON.parse(
			await (
				await createBackup(source.store, { now: () => clock.now })
			).blob.text(),
		);
		file.documents[0].wpmChangedAt = 8.64e15;

		const laptop = fleet.device();
		const phone = fleet.device();
		for (const each of [laptop, phone])
			await each.store.setSignedIn("acct-1", 1);
		const restored = await restoreBackup(laptop.store, JSON.stringify(file), {
			now: () => clock.now,
		});
		expect(restored.ok, "the file is still read as valid").toBe(true);
		const kept = await laptop.metaOf(hash);
		expect(kept?.wpm).toBe(450);
		expect(kept?.wpmChangedAt).toBeLessThanOrEqual(clock.now);

		clock.now += 60_000;
		await laptop.sync();
		await phone.sync();
		expect(await phone.speedOf(hash)).toBe(450);
		for (const wpm of [500, 320]) {
			clock.now += 1_000;
			await laptop.store.setTextSpeed(await idOf(laptop, hash), wpm);
			const sent = await laptop.sync();
			expect(sent.refused).toBe(0);
			await phone.sync();
			expect(await phone.speedOf(hash)).toBe(wpm);
		}
		// Nothing is left to send: another pass pushes nothing.
		const before = fleet.pushes().length;
		await laptop.sync();
		expect(
			fleet
				.pushes()
				.slice(before)
				.flatMap((call) => call.body?.documents ?? []),
		).toEqual([]);
		expect(
			fleet.account.state.documents.every(
				(doc) => (doc.wpmChangedAt ?? 0) <= clock.now,
			),
		).toBe(true);
	});
});
