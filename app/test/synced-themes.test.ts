import "fake-indexeddb/auto";
// Custom Themes on every device (ticket 98): the device's own list of saved themes and the
// Library's synced settings, one `customTheme:<id>` each, kept in step.
import {
	DELETED_THEME,
	MAX_THEME_NAME,
	themeKey,
	themeNameKey,
} from "@speeedy/contracts";
import {
	type DeviceState,
	type ServerState,
	type SettingEntry,
	syncDevice,
} from "@speeedy/sync";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
} from "../src/lib/library/store.ts";
import {
	deleteTheme,
	keepThemes,
	loadThemes,
	readThemeChoice,
	type SavedTheme,
	saveTheme,
	shownThemes,
	THEMES_KEY,
} from "../src/lib/saved-themes.ts";
import {
	recordTheme,
	recordThemeDeleted,
	takeSyncedThemes,
	themesOwnedElsewhere,
	withSyncedThemes,
} from "../src/lib/synced-themes.ts";
import { THEME_STORAGE_KEY } from "../src/lib/theme.ts";

function storage() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
	};
}

/**
 * The Library's settings store, as `setSetting` and `reviseSetting` keep it, with `account`
 * signed in and `seen` every Account ever signed in on the device.
 */
function library(
	account?: string,
	seen: string[] = account === undefined ? [] : [account],
) {
	let clock = 1_000;
	const held: Record<string, SettingEntry> = {};
	return {
		held,
		tick: () => ++clock,
		async setSetting(
			key: string,
			value: unknown,
			options: { unowned?: true } = {},
		) {
			held[key] = {
				value: structuredClone(value),
				changedAt: ++clock,
				...(account === undefined || options.unowned ? {} : { owner: account }),
			};
		},
		async settingsWithOwners() {
			return {
				signedIn: account ?? null,
				accountsSeen: [...seen],
				settings: structuredClone(held),
			};
		},
		async reviseSetting(key: string, value: unknown, changedAt: number) {
			const was = held[key];
			if (was === undefined || was.changedAt >= changedAt) return;
			held[key] = { ...was, value: structuredClone(value), changedAt };
		},
		async settings() {
			return Object.fromEntries(
				Object.entries(held).map(([key, { value, changedAt }]) => [
					key,
					{ value, changedAt },
				]),
			);
		},
	};
}

const theme = (id: string, name: string, paper = "#fef3dd"): SavedTheme => ({
	id,
	name,
	family: "cozy",
	picks: { light: { paper }, dark: {} },
});

/** A theme as the reader saves a new one: the list gives it its id. */
const draft = (name: string, paper = "#fef3dd") => {
	const { id: _, ...rest } = theme("unused", name, paper);
	return rest;
};

const entry = (value: SavedTheme | typeof DELETED_THEME, changedAt = 5) => ({
	value:
		"id" in value
			? { name: value.name, family: value.family, picks: value.picks }
			: { ...value },
	changedAt,
});

describe("recording a theme for Sync", () => {
	it("keeps the name, starting Theme and picks under the theme's own key, never which is in use", async () => {
		const store = library();
		await recordTheme(store, theme("t1", "Linen"));
		await recordThemeDeleted(store, "t2");
		expect(await store.settings()).toEqual({
			[themeKey("t1")]: {
				value: {
					name: "Linen",
					family: "cozy",
					picks: { light: { paper: "#fef3dd" }, dark: {} },
				},
				changedAt: expect.any(Number),
			},
			[themeKey("t2")]: { value: DELETED_THEME, changedAt: expect.any(Number) },
		});
	});
});

describe("laying what Sync brought over the device's own themes", () => {
	it("takes edits and new themes from other devices, and drops themes deleted elsewhere", () => {
		const next = withSyncedThemes(
			[theme("a", "Linen"), theme("b", "Sky"), theme("c", "Moss")],
			{
				[themeKey("a")]: entry(theme("a", "Linen", "#000000")),
				[themeKey("b")]: entry(DELETED_THEME),
				[themeKey("c")]: entry(theme("c", "Moss")),
				[themeKey("d")]: entry(theme("d", "Dune")),
			},
		);
		expect(next.saved).toEqual([
			theme("a", "Linen", "#000000"),
			theme("c", "Moss"),
			theme("d", "Dune"),
		]);
		expect(next.unrecorded).toEqual([]);
		expect(next.renamed).toEqual([]);
	});

	it("lists themes the Library has no record of, so they can be recorded", () => {
		const local = theme("a", "Linen");
		const next = withSyncedThemes([local], {});
		expect(next.saved).toEqual([local]);
		expect(next.unrecorded).toEqual([local]);
	});

	it("ignores damaged or hostile synced values, and settings that are not themes", () => {
		const next = withSyncedThemes([], {
			[themeKey("x")]: {
				value: { ...entry(theme("x", "X")).value, extra: 1 },
				changedAt: 1,
			},
			[themeKey("y")]: {
				value: entry(theme("y", "Y".repeat(41))).value,
				changedAt: 1,
			},
			"customTheme:../z": entry(theme("z", "Z")),
			[themeKey("__proto__")]: entry(theme("p", "P")),
			wpm: { value: 300, changedAt: 1 },
			...JSON.parse(
				'{"customTheme:q":{"value":{"name":"Q","family":"cozy","picks":{"light":{},"dark":{}},"__proto__":{"x":1}},"changedAt":1}}',
			),
		});
		expect(next.saved).toEqual([]);
	});

	it("keeps every theme when two devices together have more than 20", () => {
		const local = Array.from({ length: 15 }, (_, n) =>
			theme(`l${n}`, `Local ${n}`),
		);
		const synced = Object.fromEntries(
			Array.from({ length: 15 }, (_, n) => [
				themeKey(`s${n}`),
				entry(theme(`s${n}`, `Synced ${n}`)),
			]),
		);
		expect(withSyncedThemes(local, synced).saved).toHaveLength(30);
	});
});

describe("two themes with the same name", () => {
	it("are both kept, and the one with the later id gets a number added", () => {
		const next = withSyncedThemes([theme("b", "Night")], {
			[themeKey("a")]: entry(theme("a", "night"), 7),
			[themeKey("b")]: entry(theme("b", "Night"), 9),
		});
		expect(next.saved.map((each) => [each.id, each.name])).toEqual([
			["b", "Night 2"],
			["a", "night"],
		]);
		// Recorded one moment after the change it renames: any real edit made later still wins.
		expect(next.renamed).toEqual([
			{ theme: theme("b", "Night 2"), changedAt: 10 },
		]);
	});

	it("skips numbers already taken and stays within the name limit", () => {
		const long = "N".repeat(MAX_THEME_NAME);
		const next = withSyncedThemes([], {
			[themeKey("a")]: entry(theme("a", "Night")),
			[themeKey("b")]: entry(theme("b", "Night 2")),
			[themeKey("c")]: entry(theme("c", "NIGHT")),
			[themeKey("d")]: entry(theme("d", long)),
			[themeKey("e")]: entry(theme("e", long)),
		});
		const names = next.saved.map((each) => each.name);
		expect(names).toEqual([
			"Night",
			"Night 2",
			"NIGHT 3",
			long,
			`${"N".repeat(MAX_THEME_NAME - 2)} 2`,
		]);
		expect(new Set(names.map(themeNameKey)).size).toBe(names.length);
	});
});

describe("taking synced themes onto the device", () => {
	it("goes back to the starting Theme when the theme in use was deleted elsewhere", async () => {
		const here = storage();
		const store = library();
		saveTheme(here, draft("Linen"));
		const active = loadThemes(here).active;
		expect(active).toBeDefined();
		await store.setSetting(themeKey(active?.id ?? ""), DELETED_THEME);
		expect(await takeSyncedThemes(here, store)).toBe(true);
		const choice = readThemeChoice(here);
		expect(choice.active).toBeUndefined();
		expect(choice.saved).toEqual([]);
		expect(choice.family).toBe("cozy");
		expect(here.getItem(THEME_STORAGE_KEY)).toBe("cozy");
	});

	it("keeps the theme in use when another changes, and changes nothing when nothing did", async () => {
		const here = storage();
		const store = library();
		saveTheme(here, draft("Linen"));
		const linen = loadThemes(here).active as SavedTheme;
		await recordTheme(store, linen);
		await store.setSetting(themeKey("t2"), entry(theme("t2", "Sky")).value);
		expect(await takeSyncedThemes(here, store)).toBe(true);
		expect(loadThemes(here).active).toEqual(linen);
		expect(loadThemes(here).saved.map((each) => each.name)).toEqual([
			"Linen",
			"Sky",
		]);
		expect(await takeSyncedThemes(here, store)).toBe(false);
	});

	it("records themes saved before Sync knew of them", async () => {
		const here = storage();
		const store = library();
		saveTheme(here, draft("Linen"));
		const linen = loadThemes(here).active as SavedTheme;
		expect(await takeSyncedThemes(here, store)).toBe(false);
		expect((await store.settings())[themeKey(linen.id)]?.value).toEqual(
			entry(linen).value,
		);
	});

	it("refuses a new theme past 20 until the reader is under the limit", async () => {
		const here = storage();
		const store = library();
		for (let n = 0; n < 18; n++) saveTheme(here, draft(`Mine ${n}`));
		for (let n = 0; n < 4; n++)
			await store.setSetting(
				themeKey(`s${n}`),
				entry(theme(`s${n}`, `Synced ${n}`)).value,
			);
		await takeSyncedThemes(here, store);
		const { saved } = loadThemes(here);
		expect(saved).toHaveLength(22);
		const fresh = draft("New");
		expect(saveTheme(here, fresh)).toEqual({ ok: false, reason: "full" });
		// Edits still save.
		expect(
			saveTheme(here, { ...(saved[0] as SavedTheme), name: "Edited" }).ok,
		).toBe(true);
		for (const each of saved.slice(0, 2)) deleteTheme(here, each.id);
		expect(saveTheme(here, fresh)).toEqual({ ok: false, reason: "full" });
		deleteTheme(here, (saved[2] as SavedTheme).id);
		expect(saveTheme(here, fresh).ok).toBe(true);
	});

	it("leaves the device's list alone when its storage is out of reach", async () => {
		const store = library();
		await store.setSetting(themeKey("t2"), entry(theme("t2", "Sky")).value);
		expect(await takeSyncedThemes(undefined, store)).toBe(false);
	});

	it("never reads the theme list as anything but plain data", async () => {
		const here = storage();
		here.setItem(THEMES_KEY, JSON.stringify({ saved: [], activeId: "t2" }));
		const store = library();
		await store.setSetting(
			themeKey("t2"),
			entry(theme("t2", "<img src=x onerror=alert(1)>")).value,
		);
		await takeSyncedThemes(here, store);
		expect(loadThemes(here).saved[0]?.name).toBe(
			"<img src=x onerror=alert(1)>",
		);
	});
});

// Security review of ticket 98, M1 and M2.
describe("a device two Accounts use", () => {
	const owned = (
		value: SavedTheme,
		owner: string | undefined,
		changedAt = 5,
	): SettingEntry => ({
		...entry(value, changedAt),
		...(owner === undefined ? {} : { owner }),
	});

	it("settles a clash of names only among the signed-in Account's own themes, and changes neither Account's row", async () => {
		const here = storage();
		const store = library("acct-b", ["acct-a", "acct-b"]);
		const theirs = theme("a", "Linen");
		const mine = theme("b", "Linen");
		const kept = theme("c", "linen");
		store.held[themeKey("a")] = owned(theirs, "acct-a");
		store.held[themeKey("b")] = owned(mine, "acct-b");
		store.held[themeKey("c")] = { ...owned(kept, undefined), localOnly: true };
		keepThemes(here, [theirs, mine, kept]);
		const before = structuredClone(store.held);
		await takeSyncedThemes(here, store);
		expect(store.held).toEqual(before);
		const { saved } = loadThemes(here);
		expect(saved.map((each) => each.name)).toEqual(["Linen", "Linen", "linen"]);
		// On screen only, the smaller id keeps the name.
		expect(shownThemes(saved).map((each) => each.name)).toEqual([
			"Linen",
			"Linen 2",
			"linen 3",
		]);
	});

	it("still settles a clash among the signed-in Account's own themes", async () => {
		const here = storage();
		const store = library("acct-b", ["acct-a", "acct-b"]);
		store.held[themeKey("a")] = owned(theme("a", "Night"), "acct-b", 7);
		store.held[themeKey("b")] = owned(theme("b", "night"), "acct-b", 9);
		await takeSyncedThemes(here, store);
		expect(store.held[themeKey("b")]).toEqual(
			owned(theme("b", "night 2"), "acct-b", 10),
		);
		expect(store.held[themeKey("a")]).toEqual(
			owned(theme("a", "Night"), "acct-b", 7),
		);
	});

	it("finds the themes another Account owns, and none signed out", async () => {
		const signedIn = library("acct-b");
		signedIn.held[themeKey("a")] = owned(theme("a", "A"), "acct-a");
		signedIn.held[themeKey("b")] = owned(theme("b", "B"), "acct-b");
		signedIn.held[themeKey("c")] = owned(theme("c", "C"), undefined);
		signedIn.held.wpm = { value: 300, changedAt: 1, owner: "acct-a" };
		expect(await themesOwnedElsewhere(signedIn)).toEqual(new Set(["a"]));
		const signedOut = library();
		signedOut.held[themeKey("a")] = owned(theme("a", "A"), "acct-a");
		expect(await themesOwnedElsewhere(signedOut)).toEqual(new Set());
	});

	it("records a theme the Library has no record of for nobody, so the next pass asks before it goes up", async () => {
		const here = storage();
		saveTheme(here, draft("Linen"));
		const linen = loadThemes(here).active as SavedTheme;
		const store = library("acct-b", ["acct-a", "acct-b"]);
		await takeSyncedThemes(here, store);
		expect(store.held[themeKey(linen.id)]).toEqual({
			value: entry(linen).value,
			changedAt: expect.any(Number),
		});
		const result = syncDevice({
			device: {
				generation: "g1",
				documents: [],
				tombstones: [],
				sessions: [],
				settings: store.held,
				dailyGoalChanges: [],
				trainingResults: [],
			},
			server: {
				generation: "g1",
				documents: [],
				tombstones: [],
				sessions: [],
				settings: {},
				dailyGoalChanges: [],
				trainingResults: [],
			},
			now: store.tick(),
			newId: () => "unused",
			account: "acct-b",
			otherAccount: "acct-a",
		});
		expect(result.status).toBe("question");
	});

	it("records it as the signed-in Account's when no other Account has been seen", async () => {
		const here = storage();
		saveTheme(here, draft("Linen"));
		const linen = loadThemes(here).active as SavedTheme;
		const store = library("acct");
		await takeSyncedThemes(here, store);
		expect(store.held[themeKey(linen.id)]?.owner).toBe("acct");
	});
});

describe("two devices of one Account", () => {
	const account = "acct";

	/** One device: its own list, its Library, and a Sync pass that ends by taking themes in. */
	function device() {
		const here = storage();
		const store = library(account);
		let generation: string | null = null;
		return {
			here,
			store,
			async pass(server: ServerState): Promise<ServerState> {
				const state: DeviceState = {
					generation,
					documents: [],
					tombstones: [],
					sessions: [],
					settings: store.held,
					dailyGoalChanges: [],
					trainingResults: [],
				};
				const result = syncDevice({
					device: state,
					server,
					now: store.tick(),
					newId: () => "unused",
					account,
				});
				if (result.status !== "synced") throw new Error("asked");
				for (const key of Object.keys(store.held)) delete store.held[key];
				Object.assign(store.held, result.device.settings);
				generation = result.generation;
				await takeSyncedThemes(here, store);
				return result.server;
			},
		};
	}

	const emptyServer = (): ServerState => ({
		generation: "g1",
		documents: [],
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
	});

	const namesOf = (here: ReturnType<typeof storage>) =>
		Object.fromEntries(
			loadThemes(here).saved.map((each) => [each.id, each.name]),
		);

	it("that both renumber a clash end with the same names, and stop renaming", async () => {
		const names = fc.constantFrom("Night", "night", "Night 2", "Sky");
		const op = fc.record({
			device: fc.constantFrom(0, 1),
			/** Which of the device's themes to rename, or none to make a new one. */
			edit: fc.option(fc.nat({ max: 5 })),
			name: names,
			sync: fc.boolean(),
		});
		await fc.assert(
			fc.asyncProperty(fc.array(op, { maxLength: 12 }), async (ops) => {
				const devices = [device(), device()];
				let server = emptyServer();
				for (const each of ops) {
					const at = devices[each.device] as ReturnType<typeof device>;
					// A reader saves through the list, which refuses a name taken on this device.
					const { saved } = loadThemes(at.here);
					const edited =
						each.edit === null ? undefined : saved[each.edit % saved.length];
					const made = saveTheme(
						at.here,
						edited ? { ...edited, name: each.name } : draft(each.name),
					);
					if (made.ok && made.active) await recordTheme(at.store, made.active);
					if (each.sync) server = await at.pass(server);
				}
				for (let round = 0; round < 3; round++)
					for (const at of devices) server = await at.pass(server);
				const [one, two] = devices.map((at) => namesOf(at.here));
				expect(one).toEqual(two);
				const shown = Object.values(one ?? {});
				expect(new Set(shown.map(themeNameKey)).size).toBe(shown.length);
				// Settled: a further pass on either device changes nothing.
				const held = devices.map((at) => structuredClone(at.store.held));
				for (const at of devices) server = await at.pass(server);
				expect(devices.map((at) => at.store.held)).toEqual(held);
			}),
			{ numRuns: 60 },
		);
	});
});

describe("the Library's rename of a synced theme", () => {
	it("keeps whose it is and whether it stays here, and never undoes a later change", async () => {
		let now = 10;
		const store = createLibraryStore({
			name: `${LIBRARY_DB_NAME}-revise`,
			now: () => now,
		});
		await store.setSignedIn("acct-a", 1);
		await store.setSetting(themeKey("a"), entry(theme("a", "Night")).value);
		await store.reviseSetting(
			themeKey("a"),
			entry(theme("a", "Night 2")).value,
			11,
		);
		const records = await store.syncRecords();
		expect(records.settings[themeKey("a")]).toEqual({
			...entry(theme("a", "Night 2"), 11),
			owner: "acct-a",
		});
		now = 20;
		await store.setSetting(themeKey("a"), entry(theme("a", "Edited")).value);
		await store.reviseSetting(
			themeKey("a"),
			entry(theme("a", "Night 2")).value,
			12,
		);
		await store.reviseSetting(
			themeKey("b"),
			entry(theme("b", "New")).value,
			12,
		);
		expect(await store.settings()).toEqual({
			[themeKey("a")]: entry(theme("a", "Edited"), 20),
		});
		store.close();
	});
});

describe("the Library's settings with whose they are", () => {
	it("names the Account signed in and every one seen, and writes a setting for nobody when asked", async () => {
		const store = createLibraryStore({
			name: `${LIBRARY_DB_NAME}-owners`,
			now: () => 10,
		});
		await store.setSignedIn("acct-a", 1);
		await store.setSignedIn("acct-b", 2);
		await store.setSetting(themeKey("a"), entry(theme("a", "Mine")).value);
		await store.setSetting(themeKey("b"), entry(theme("b", "Nobody's")).value, {
			unowned: true,
		});
		expect(await store.settingsWithOwners()).toEqual({
			signedIn: "acct-b",
			accountsSeen: ["acct-a", "acct-b"],
			settings: {
				[themeKey("a")]: { ...entry(theme("a", "Mine"), 10), owner: "acct-b" },
				[themeKey("b")]: entry(theme("b", "Nobody's"), 10),
			},
		});
		store.close();
	});
});
