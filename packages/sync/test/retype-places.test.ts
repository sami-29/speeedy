// Retype typing places in Sync (ticket 124): each document's place is its own synced
// setting, `retypePlace:<contentHash>`, holding the place or a deleted marker.
import { DELETED_RETYPE_PLACE, retypePlaceKey } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	applyPush,
	claimsSetting,
	type DeviceState,
	isPushableSetting,
	isSettingValue,
	isSyncedSetting,
	mergeSettings,
	type ServerState,
	type SettingEntry,
	SyncError,
	syncDevice,
	syncedCopies,
} from "../src/index.ts";
import { device, deviceDoc, NOW, run, server, synced } from "./fixtures.ts";

const HASH = "b".repeat(64);
const KEY = retypePlaceKey(HASH);

const place = (offset: number, finishedWords = 2) => ({
	offset,
	finishedWords,
});

const live = (
	offset: number,
	changedAt: number,
	owner?: string,
): SettingEntry => ({
	value: place(offset),
	changedAt,
	...(owner === undefined ? {} : { owner }),
});

const gone = (changedAt: number, owner?: string): SettingEntry => ({
	value: { ...DELETED_RETYPE_PLACE },
	changedAt,
	...(owner === undefined ? {} : { owner }),
});

const emptyPush = () => ({
	documents: [],
	uploads: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
});

describe("a typing place is a synced setting", () => {
	it("is named by the document's content hash, holding a place or a deleted marker", () => {
		expect(isSyncedSetting(KEY)).toBe(true);
		expect(isSettingValue(KEY, place(10))).toBe(true);
		expect(isSettingValue(KEY, DELETED_RETYPE_PLACE)).toBe(true);
		expect(isSettingValue(KEY, { ...place(10), extra: 1 })).toBe(false);
		expect(isSettingValue(KEY, null)).toBe(false);
		expect(isSettingValue(KEY, { deleted: "yes" })).toBe(false);
		// Malformed keys that claim the prefix are refused, not ignored.
		for (const bad of [
			"retypePlace:",
			"retypePlace:abc",
			`retypePlace:${"A".repeat(64)}`,
			`retypePlace:${"b".repeat(65)}`,
			"retypePlace:../x",
		]) {
			expect(isSyncedSetting(bad), bad).toBe(false);
			expect(claimsSetting(bad), bad).toBe(true);
			expect(isSettingValue(bad, place(1)), bad).toBe(false);
			expect(
				isPushableSetting(bad, { value: place(1), changedAt: 1 }),
				bad,
			).toBe(false);
		}
	});

	it("refuses a push with a malformed key or place, and stores a good one", () => {
		const push = (settings: Record<string, unknown>) => () =>
			applyPush(server(), {
				...emptyPush(),
				settings: settings as Record<string, SettingEntry>,
			});
		expect(push({ [KEY]: live(10, 5) })).not.toThrow();
		expect(push({ [KEY]: gone(5) })).not.toThrow();
		for (const bad of [
			{ [KEY]: { value: place(10), changedAt: -1 } },
			{ [KEY]: { value: place(10), changedAt: 1.5 } },
			{ [KEY]: { value: { offset: -1, finishedWords: 0 }, changedAt: 1 } },
			{ [KEY]: { value: { offset: 1.5, finishedWords: 0 }, changedAt: 1 } },
			{
				[KEY]: {
					value: { offset: 1, finishedWords: 0, extra: true },
					changedAt: 1,
				},
			},
			{ [KEY]: { value: { deleted: false }, changedAt: 1 } },
			{ "retypePlace:bad": { value: place(10), changedAt: 1 } },
		])
			expect(push(bad), JSON.stringify(bad)).toThrow(SyncError);
	});

	it("keeps the later change, and a delete is a change like any other", () => {
		const deleted = gone(5);
		const later = live(40, 9);
		expect(mergeSettings({ [KEY]: deleted }, { [KEY]: later })[KEY]).toEqual(
			later,
		);
		expect(mergeSettings({ [KEY]: later }, { [KEY]: deleted })[KEY]).toEqual(
			later,
		);
		// Saving a place later for the same text beats the old delete.
		const again = live(12, 10);
		expect(mergeSettings({ [KEY]: deleted }, { [KEY]: again })[KEY]).toEqual(
			again,
		);
		// And a later delete beats the place.
		const laterDelete = gone(11);
		expect(
			mergeSettings({ [KEY]: again }, { [KEY]: laterDelete })[KEY],
		).toEqual(laterDelete);
	});

	it("ignores a typing place's live value on a document kept on this device only", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("d1", {
						contentHash: HASH,
						deviceOnly: true,
						deviceOnlyChangedAt: 5,
					}),
				],
				settings: { [KEY]: live(10, 6, "acct") },
			}),
			server: server(),
			account: "acct",
		});
		expect(result.push.settings).toEqual({});
		// No device setting means nothing was sent or written for its key.
		expect(result.device.settings[KEY]).toEqual(live(10, 6, "acct"));
	});

	it("sends no key at all for a device-only document the account has never held", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("d1", {
						contentHash: HASH,
						deviceOnly: true,
						deviceOnlyChangedAt: 9,
					}),
				],
				settings: { [KEY]: gone(9, "acct") },
			}),
			server: server(),
			account: "acct",
		});
		expect(result.push.settings).toEqual({});
	});

	it("holds a new import's live place until the import itself may go up", () => {
		const held = synced({
			device: device({
				documents: [
					deviceDoc("d1", {
						contentHash: HASH,
						holdUntil: NOW + 10_000,
					}),
				],
				settings: { [KEY]: live(10, 6, "acct") },
			}),
			server: server(),
			account: "acct",
		});
		expect(held.push.settings).toEqual({});
		const sent = synced({
			device: device({
				documents: [
					deviceDoc("d1", {
						contentHash: HASH,
						holdUntil: NOW + 10_000,
					}),
				],
				settings: { [KEY]: live(10, 6, "acct") },
			}),
			server: server(),
			account: "acct",
			sendHeld: true,
		});
		expect(sent.push.settings[KEY]).toEqual(live(10, 6));
	});

	it("sends a delete for a device-only document's old place to remove it from the server", () => {
		const result = synced({
			device: device({
				documents: [
					deviceDoc("d1", {
						contentHash: HASH,
						deviceOnly: true,
						deviceOnlyChangedAt: 9,
					}),
				],
				settings: { [KEY]: gone(9, "acct") },
			}),
			server: server({ settings: { [KEY]: live(10, 5) } }),
			account: "acct",
		});
		expect(result.push.settings[KEY]).toEqual(gone(9));
	});

	it("counts a typing place changed here that the account has not got at sign-out", () => {
		const copies = syncedCopies({
			account: "acct",
			device: device({ settings: { [KEY]: live(10, 9, "acct") } }),
			server: server({ settings: { [KEY]: live(10, 5) } }),
		});
		expect(copies.unsynced).toBe(1);
	});
});

describe("two devices and their typing places", () => {
	const account = "acct";

	/** Sync one device's settings with the account through the shared merge rules. */
	function pass(
		deviceState: DeviceState,
		serverState: ServerState,
	): { device: DeviceState; server: ServerState } {
		const result = syncDevice({
			device: deviceState,
			server: serverState,
			now: NOW,
			newId: () => "unused",
			account,
		});
		if (result.status !== "synced") throw new Error("asked");
		expect(applyPush(serverState, result.push).refused).toEqual([]);
		return { device: result.device, server: result.server };
	}

	const start = () => ({
		laptop: device({ generation: null }),
		phone: device({ generation: null }),
		account: server({ settings: {} }),
	});

	const set = (state: DeviceState, entry: SettingEntry): DeviceState => ({
		...state,
		settings: { ...state.settings, [KEY]: { ...entry, owner: account } },
	});

	it("moving on: a place saved on one device reaches the other", () => {
		let { laptop, phone, account: held } = start();
		({ device: laptop, server: held } = pass(set(laptop, live(10, 1)), held));
		({ device: phone, server: held } = pass(phone, held));
		expect(phone.settings[KEY]).toMatchObject({ value: place(10) });

		({ device: phone, server: held } = pass(set(phone, live(40, 2)), held));
		({ device: laptop, server: held } = pass(laptop, held));
		expect(laptop.settings[KEY]).toMatchObject({ value: place(40) });
	});

	it("both changing it: the later change wins wherever it is typed", () => {
		let { laptop, phone, account: held } = start();
		({ device: laptop, server: held } = pass(laptop, held));
		({ device: phone, server: held } = pass(phone, held));

		// Both change it while offline from each other: laptop at 10, phone at 20.
		laptop = set(laptop, live(10, 10));
		phone = set(phone, live(20, 20));
		({ device: laptop, server: held } = pass(laptop, held));
		({ device: phone, server: held } = pass(phone, held));
		({ device: laptop, server: held } = pass(laptop, held));
		expect(laptop.settings[KEY]).toMatchObject({ value: place(20) });
		expect(phone.settings[KEY]).toMatchObject({ value: place(20) });
	});

	it("deleting: removes the place everywhere and keeps it deleted against an old copy", () => {
		let { laptop, phone, account: held } = start();
		({ device: laptop, server: held } = pass(set(laptop, live(10, 1)), held));
		({ device: phone, server: held } = pass(phone, held));

		// The phone was offline with an older copy; the laptop deletes the place later.
		const offlineOld = set(phone, live(10, 1));
		({ device: laptop, server: held } = pass(set(laptop, gone(5)), held));
		({ device: phone, server: held } = pass(phone, held));
		expect(phone.settings[KEY]).toEqual(gone(5, account));

		// The old copy comes back with an earlier time: the delete still wins.
		({ device: laptop, server: held } = pass(offlineOld, held));
		expect(laptop.settings[KEY]).toEqual(gone(5, account));
		expect(held.settings[KEY]).toEqual(gone(5));
	});

	it("adding the same document again later starts fresh, not blocked by the old delete", () => {
		let { laptop, phone, account: held } = start();
		({ device: laptop, server: held } = pass(set(laptop, live(10, 1)), held));
		({ device: laptop, server: held } = pass(set(laptop, gone(2)), held));
		({ device: phone, server: held } = pass(phone, held));
		expect(phone.settings[KEY]).toEqual(gone(2, account));

		({ device: laptop, server: held } = pass(set(laptop, live(0, 3)), held));
		({ device: phone, server: held } = pass(phone, held));
		expect(laptop.settings[KEY]).toEqual(live(0, 3, account));
		expect(phone.settings[KEY]).toEqual({
			value: place(0),
			changedAt: 3,
			owner: account,
		});
	});

	it("an older app that does not know the key leaves the account's place alone", () => {
		const held = server({ settings: { [KEY]: live(10, 5) } });
		// An older app pushes only the settings it knows.
		const done = applyPush(held, {
			...emptyPush(),
			settings: { wpm: { value: 420, changedAt: 9 } },
		}).server;
		expect(done.settings[KEY]).toEqual(live(10, 5));
		expect(done.settings.wpm).toEqual({ value: 420, changedAt: 9 });
	});

	it("asks about a typing place changed signed out on a device another Account used", () => {
		const result = run({
			device: device({
				settings: { [KEY]: live(10, 5) },
			}),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		});
		expect(result).toEqual({
			status: "question",
			documents: 0,
			records: 1,
		});
	});
});
