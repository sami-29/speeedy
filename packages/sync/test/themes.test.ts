// Custom Themes in Sync (ticket 98): each theme is its own synced setting, `customTheme:<id>`,
// holding the theme or, once deleted, the deleted marker.
import { DELETED_THEME, themeKey } from "@speeedy/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	applyPush,
	type DeviceState,
	isSettingValue,
	isSyncedSetting,
	mergeSettings,
	type ServerState,
	type SettingEntry,
	SyncError,
	syncDevice,
	syncedCopies,
} from "../src/index.ts";
import {
	counter,
	device,
	deviceDoc,
	NOW,
	run,
	server,
	synced,
} from "./fixtures.ts";

const theme = (name: string, paper = "#fef3dd") => ({
	name,
	family: "cozy",
	picks: { light: { paper }, dark: {} },
});

const live = (name: string, changedAt: number, owner?: string) => ({
	value: theme(name),
	changedAt,
	...(owner === undefined ? {} : { owner }),
});

const gone = (changedAt: number, owner?: string) => ({
	value: { ...DELETED_THEME },
	changedAt,
	...(owner === undefined ? {} : { owner }),
});

const A = themeKey("a");
const B = themeKey("b");

const emptyPush = () => ({
	documents: [],
	uploads: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
});

describe("a Custom Theme is a synced setting", () => {
	it("syncs under its own key, with a theme or the deleted marker as its value", () => {
		expect(isSyncedSetting(A)).toBe(true);
		expect(isSettingValue(A, theme("Linen"))).toBe(true);
		expect(isSettingValue(A, DELETED_THEME)).toBe(true);
		expect(isSettingValue(A, { ...theme("Linen"), extra: 1 })).toBe(false);
		expect(isSettingValue(A, true)).toBe(false);
		expect(isSettingValue(A, null)).toBe(false);
		// The theme in use and light or dark stay on the device.
		for (const key of [
			"theme",
			"appearance",
			"activeTheme",
			"speeedy.customThemes",
		])
			expect(isSyncedSetting(key), key).toBe(false);
		expect(isSyncedSetting("customTheme:")).toBe(false);
		expect(isSyncedSetting("customTheme:a b")).toBe(false);
	});

	it("refuses a push with a malformed theme, or a theme key with a bad id", () => {
		const push = (settings: Record<string, unknown>) => () =>
			applyPush(server(), {
				...emptyPush(),
				settings: settings as Record<string, SettingEntry>,
			});
		expect(
			push({ [A]: { value: theme("Linen"), changedAt: 1 } }),
		).not.toThrow();
		expect(push({ [A]: { value: DELETED_THEME, changedAt: 1 } })).not.toThrow();
		for (const bad of [
			{ [A]: { value: { ...theme("Linen"), family: "night" }, changedAt: 1 } },
			{ [A]: { value: theme("x".repeat(41)), changedAt: 1 } },
			{ [A]: { value: theme("Linen", "red"), changedAt: 1 } },
			{ [A]: { value: theme("Linen"), changedAt: -1 } },
			{ [A]: { value: { deleted: "yes" }, changedAt: 1 } },
			{ "customTheme:a/b": { value: theme("Linen"), changedAt: 1 } },
			{ "customTheme:": { value: theme("Linen"), changedAt: 1 } },
		])
			expect(push(bad), JSON.stringify(bad)).toThrow(SyncError);
	});

	// Security review of ticket 98, L1: a time no later edit could beat, or one past what a clock
	// can read, would stop that setting changing for good.
	it("takes a setting's time only as a whole number from 0 to the latest a clock can read", () => {
		const at = (changedAt: number) => () =>
			applyPush(server(), {
				...emptyPush(),
				settings: { [A]: { value: theme("Linen"), changedAt } },
			});
		for (const good of [0, NOW, 8.64e15])
			expect(at(good), String(good)).not.toThrow();
		for (const bad of [1.5, 8.64e15 + 1, 1e300, -1])
			expect(at(bad), String(bad)).toThrow(SyncError);
		expect(() =>
			applyPush(server(), {
				...emptyPush(),
				settings: { wpm: { value: 300, changedAt: 2.5 } },
			}),
		).toThrow(SyncError);
	});
});

// Security review of ticket 98, M3: a setting no push could carry, from a restored backup or a
// row stored before the checks, must not stop every pass on the device.
describe("a setting this device holds that no push could carry", () => {
	const bad = {
		[A]: { value: 5, changedAt: 3, owner: "acct" },
		[themeKey("c")]: { value: theme("Moss"), changedAt: -1, owner: "acct" },
		[themeKey("d")]: { value: theme("Dune"), changedAt: 1.5, owner: "acct" },
		wpm: { value: "fast", changedAt: 4, owner: "acct" },
	};

	it("stays on the device, out of the pass, and the rest still syncs", () => {
		const result = synced({
			device: device({
				documents: [deviceDoc("d1")],
				settings: { ...bad, [B]: live("Sky", 2, "acct") },
			}),
			server: server(),
			account: "acct",
		});
		expect(result.push.settings).toEqual({ [B]: live("Sky", 2) });
		expect(result.push.documents.map((each) => each.id)).toEqual(["d1"]);
		for (const [key, entry] of Object.entries(bad))
			expect(result.device.settings[key], key).toEqual(entry);
	});

	it("is not asked about on a device another Account used", () => {
		const unowned = Object.fromEntries(
			Object.entries(bad).map(([key, { value, changedAt }]) => [
				key,
				{ value, changedAt },
			]),
		);
		const result = run({
			device: device({ settings: unowned }),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		});
		expect(result.status).toBe("synced");
	});
});

describe("merging themes", () => {
	it("keeps changes to two different themes from two devices", () => {
		const merged = mergeSettings(
			{ [A]: live("Linen", 5) },
			{ [B]: live("Sky", 3) },
		);
		expect(merged).toEqual({ [A]: live("Linen", 5), [B]: live("Sky", 3) });
	});

	it("takes the later change to the same theme", () => {
		const early = live("Linen", 3);
		const late = { value: theme("Linen", "#000000"), changedAt: 9 };
		expect(mergeSettings({ [A]: early }, { [A]: late })[A]).toEqual(late);
		expect(mergeSettings({ [A]: late }, { [A]: early })[A]).toEqual(late);
	});

	it("keeps a deleted theme deleted, even against a later edit from a device that was offline", () => {
		const deleted = gone(5);
		const edit = live("Linen", 9);
		expect(mergeSettings({ [A]: deleted }, { [A]: edit })[A]).toEqual(deleted);
		expect(mergeSettings({ [A]: edit }, { [A]: deleted })[A]).toEqual(deleted);
	});

	it("merges in any order and any grouping to the same themes", () => {
		const entry = fc.oneof(
			fc
				.record({
					name: fc.constantFrom("Linen", "Sky"),
					paper: fc.constantFrom("#000000", "#ffffff"),
					at: fc.integer({ min: 0, max: 4 }),
				})
				.map(({ name, paper, at }) => ({
					value: theme(name, paper),
					changedAt: at,
				})),
			fc.integer({ min: 0, max: 4 }).map((at) => gone(at)),
		);
		const settings = fc.dictionary(fc.constantFrom(A, B), entry);
		fc.assert(
			fc.property(settings, settings, settings, (x, y, z) => {
				expect(mergeSettings(x, y)).toEqual(mergeSettings(y, x));
				expect(mergeSettings(mergeSettings(x, y), z)).toEqual(
					mergeSettings(x, mergeSettings(y, z)),
				);
				expect(mergeSettings(x, x)).toEqual(x);
			}),
		);
	});
});

/** Theme settings only, without who owns them here: what two devices must agree on. */
const themesOf = (settings: Record<string, SettingEntry>) =>
	Object.fromEntries(
		Object.entries(settings)
			.filter(([key]) => key.startsWith("customTheme:"))
			.map(([key, { value, changedAt }]) => [key, { value, changedAt }]),
	);

describe("two devices", () => {
	const account = "acct";

	type Op =
		| { kind: "save"; device: 0 | 1; id: string; name: string }
		| { kind: "delete"; device: 0 | 1; id: string }
		| { kind: "sync"; device: 0 | 1 };

	const op: fc.Arbitrary<Op> = fc.oneof(
		fc.record({
			kind: fc.constant("save" as const),
			device: fc.constantFrom(0 as const, 1 as const),
			id: fc.constantFrom("a", "b", "c"),
			name: fc.constantFrom("Linen", "Sky", "Moss"),
		}),
		fc.record({
			kind: fc.constant("delete" as const),
			device: fc.constantFrom(0 as const, 1 as const),
			id: fc.constantFrom("a", "b", "c"),
		}),
		fc.record({
			kind: fc.constant("sync" as const),
			device: fc.constantFrom(0 as const, 1 as const),
		}),
	);

	function play(ops: readonly Op[]) {
		const devices: DeviceState[] = [
			device({ generation: null }),
			device({ generation: null }),
		];
		let account_: ServerState = server();
		let clock = 0;
		/** The last change made to each theme, and whether any device deleted it. */
		const last = new Map<string, { value: unknown; at: number }>();
		const deleted = new Set<string>();
		const pass = (index: 0 | 1) => {
			const result = syncDevice({
				device: devices[index] as DeviceState,
				server: account_,
				now: NOW,
				newId: counter("n"),
				account,
			});
			if (result.status !== "synced") throw new Error("asked");
			expect(applyPush(account_, result.push).refused).toEqual([]);
			devices[index] = result.device;
			account_ = result.server;
		};
		for (const each of ops) {
			if (each.kind === "sync") {
				pass(each.device);
				continue;
			}
			const here = devices[each.device] as DeviceState;
			// A theme deleted here is gone from this device's list: it cannot be edited again.
			const held = here.settings[themeKey(each.id)];
			if (held !== undefined && "deleted" in (held.value as object)) continue;
			clock++;
			const value =
				each.kind === "save" ? theme(each.name) : { ...DELETED_THEME };
			devices[each.device] = {
				...here,
				settings: {
					...here.settings,
					[themeKey(each.id)]: { value, changedAt: clock, owner: account },
				},
			};
			if (each.kind === "delete") deleted.add(each.id);
			else last.set(each.id, { value, at: clock });
		}
		for (const index of [0, 1, 0, 1] as const) pass(index);
		return { devices, server: account_, last, deleted };
	}

	it("end with the same themes, whatever order they change and sync in", () => {
		fc.assert(
			fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
				const { devices, server: held, last, deleted } = play(ops);
				const [one, two] = devices.map((each) =>
					themesOf((each as DeviceState).settings),
				);
				expect(one).toEqual(two);
				expect(one).toEqual(themesOf(held.settings));
				for (const id of ["a", "b", "c"]) {
					const entry = one?.[themeKey(id)];
					// Deleted anywhere, it is deleted everywhere; otherwise the latest change holds.
					if (deleted.has(id)) expect(entry?.value).toEqual(DELETED_THEME);
					else if (last.has(id))
						expect(entry?.value).toEqual(last.get(id)?.value);
					else expect(entry).toBeUndefined();
				}
			}),
		);
	});

	it("a device that was offline does not bring a deleted theme back", () => {
		const { devices, server: held } = play([
			{ kind: "save", device: 0, id: "a", name: "Linen" },
			{ kind: "sync", device: 0 },
			{ kind: "sync", device: 1 },
			{ kind: "delete", device: 0, id: "a" },
			{ kind: "sync", device: 0 },
		]);
		expect(themesOf(held.settings)[A]?.value).toEqual(DELETED_THEME);
		expect(themesOf((devices[1] as DeviceState).settings)[A]?.value).toEqual(
			DELETED_THEME,
		);
	});
});

describe("whose themes go up", () => {
	it("keeps another Account's themes on this device and never sends them", () => {
		const result = synced({
			device: device({ settings: { [A]: live("Linen", 5, "acct-a") } }),
			server: server(),
			account: "acct-b",
		});
		expect(result.push.settings).toEqual({});
		expect(result.device.settings[A]).toEqual(live("Linen", 5, "acct-a"));
	});

	it("brings the signed-in Account's themes to a fresh device at First sync without asking", () => {
		const result = synced({
			device: device({
				generation: null,
				settings: { [B]: live("Sky", 2) },
			}),
			server: server({ settings: { [A]: live("Linen", 5) } }),
			account: "acct",
		});
		expect(result.device.settings).toEqual({
			[A]: live("Linen", 5, "acct"),
			[B]: live("Sky", 2, "acct"),
		});
		expect(result.push.settings).toEqual({ [B]: live("Sky", 2) });
	});

	describe("made signed out, on a device another Account used", () => {
		const loose = {
			device: device({ settings: { [A]: live("Linen", 5) } }),
			server: server(),
			account: "acct-b",
			otherAccount: "acct-a",
		};

		it("asks first, counting each theme", () => {
			expect(run(loose)).toEqual({
				status: "question",
				documents: 0,
				records: 1,
			});
		});

		it("Keep leaves them on this device for nobody, and no later pass sends them", () => {
			const kept = synced({ ...loose, firstSyncAnswer: "keep" });
			expect(kept.push.settings).toEqual({});
			expect(kept.device.settings[A]).toEqual({
				...live("Linen", 5),
				localOnly: true,
			});
			for (const account of ["acct-a", "acct-b"])
				expect(
					synced({ device: kept.device, server: server(), account }).push
						.settings,
				).toEqual({});
		});

		it("Add sends them to the signed-in Account", () => {
			const added = synced({ ...loose, firstSyncAnswer: "add" });
			expect(added.push.settings).toEqual({ [A]: live("Linen", 5) });
			expect(added.device.settings[A]).toEqual(live("Linen", 5, "acct-b"));
		});
	});

	it("counts a theme the account has not got yet at sign-out", () => {
		const copies = syncedCopies({
			account: "acct",
			device: device({
				settings: {
					[A]: live("Linen", 9, "acct"),
					[B]: live("Sky", 2, "acct"),
				},
			}),
			server: server({
				settings: { [A]: live("Linen", 5), [B]: live("Sky", 2) },
			}),
		});
		expect(copies.unsynced).toBe(1);
	});
});
