import assert from "node:assert/strict";
import { it } from "vitest";
import {
	chooseTheme,
	deleteTheme,
	loadThemes,
	readThemeChoice,
	saveTheme,
	shownThemes,
	THEMES_KEY,
	themeAccess,
} from "../src/lib/saved-themes.ts";

function device() {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => {
			values.set(key, value);
		},
	};
}

const draft = {
	name: "  Linen  ",
	family: "cozy" as const,
	picks: { light: { paper: "#fef3dd" }, dark: {} },
};

it("saves only the picks under a trimmed name and keeps the id through edits", () => {
	const storage = device();
	const result = saveTheme(storage, draft);
	assert.ok(result.ok);
	const { active, saved } = loadThemes(storage);
	assert.ok(active?.id);
	assert.deepEqual(saved, [{ ...draft, name: "Linen", id: active.id }]);
	assert.ok(saveTheme(storage, { ...active, name: "L".repeat(41) }).ok);
	assert.deepEqual(loadThemes(storage).active, {
		...active,
		name: "L".repeat(40),
	});
});

it("refuses blank and taken names both on save and rename, leaving both themes intact", () => {
	const storage = device();
	saveTheme(storage, draft);
	saveTheme(storage, { ...draft, name: "Sky" });
	const before = loadThemes(storage);
	assert.ok(before.active);
	for (const input of [draft, before.active]) {
		assert.deepEqual(saveTheme(storage, { ...input, name: "  " }), {
			ok: false,
			reason: "blank",
		});
		assert.deepEqual(saveTheme(storage, { ...input, name: " linen " }), {
			ok: false,
			reason: "taken",
		});
	}
	assert.deepEqual(loadThemes(storage), before);
});

it("at twenty themes still allows edits, but refuses another save", () => {
	const storage = device();
	for (let n = 1; n <= 20; n++)
		assert.ok(saveTheme(storage, { ...draft, name: String(n) }).ok);
	assert.deepEqual(saveTheme(storage, draft), { ok: false, reason: "full" });
	const { active } = loadThemes(storage);
	assert.ok(active);
	assert.ok(saveTheme(storage, { ...active, name: "Linen" }).ok);
	assert.equal(loadThemes(storage).saved.length, 20);
});

it("drops damaged records, duplicate ids and unknown selections while keeping valid neighbours", () => {
	const storage = device();
	const good = { ...draft, name: "Linen", id: "good" };
	for (const value of ["{", "null", '{"saved":{}}']) {
		storage.setItem(THEMES_KEY, value);
		assert.deepEqual(loadThemes(storage), { saved: [], active: undefined });
	}
	const damaged = [
		null,
		{},
		{ ...good, id: "" },
		{ ...good, id: "old", family: "sepia" },
		{ ...good, id: "blank", name: " " },
		{ ...good, id: "long", name: "a".repeat(41) },
		{ ...good, id: "broken", picks: { light: { paper: "bad" }, dark: {} } },
		{ ...good, id: "missing", picks: { light: {} } },
		{ ...good, id: "unknown", picks: { light: { rule: "#123456" }, dark: {} } },
		{ ...good, id: "empty", picks: null },
	];
	storage.setItem(
		THEMES_KEY,
		JSON.stringify({ saved: [...damaged, good, good], activeId: "broken" }),
	);
	assert.deepEqual(loadThemes(storage), { saved: [good], active: undefined });
});

it("switches and deletes without a plan check, falling back to the active theme's starting family", () => {
	const storage = device();
	saveTheme(storage, draft);
	const linen = loadThemes(storage).active;
	assert.ok(linen);
	saveTheme(storage, { ...draft, name: "Cloud", family: "editorial" });
	const cloud = loadThemes(storage).active;
	assert.ok(cloud);
	chooseTheme(storage, "speeedy");
	assert.equal(readThemeChoice(storage).active, undefined);
	chooseTheme(storage, linen);
	deleteTheme(storage, cloud.id);
	assert.deepEqual(readThemeChoice(storage).active, linen);
	deleteTheme(storage, linen.id);
	assert.equal(readThemeChoice(storage).family, "cozy");
	assert.equal(readThemeChoice(storage).active, undefined);
	assert.deepEqual(loadThemes(storage).saved, []);
});

it("keeps only the picks and the starting family in what it stores", () => {
	const storage = device();
	saveTheme(storage, draft);
	const raw = JSON.parse(storage.getItem(THEMES_KEY) ?? "{}");
	assert.deepEqual(Object.keys(raw.saved[0]).sort(), [
		"family",
		"id",
		"name",
		"picks",
	]);
	assert.deepEqual(raw.saved[0].picks, draft.picks);
});

it("never overwrites another theme, and only an edit keeps its own name", () => {
	const storage = device();
	saveTheme(storage, draft);
	const linen = loadThemes(storage).active;
	assert.ok(linen);
	const other = { ...draft, picks: { light: { paper: "#000000" }, dark: {} } };
	assert.deepEqual(saveTheme(storage, other), { ok: false, reason: "taken" });
	assert.deepEqual(loadThemes(storage).saved, [linen]);
	assert.ok(saveTheme(storage, { ...linen, name: "LINEN" }).ok);
	assert.deepEqual(
		saveTheme(storage, { ...linen, id: "gone", name: "Other" }),
		{ ok: false, reason: "missing" },
	);
});

it("reports a refusal when the device will not store, and keeps what was there", () => {
	const storage = device();
	saveTheme(storage, draft);
	const before = loadThemes(storage);
	const full = {
		getItem: storage.getItem,
		setItem: () => {
			throw new DOMException("full", "QuotaExceededError");
		},
	};
	assert.deepEqual(saveTheme(full, { ...draft, name: "Sky" }), {
		ok: false,
		reason: "storage",
	});
	assert.deepEqual(deleteTheme(full, before.saved[0]?.id ?? ""), {
		ok: false,
		reason: "storage",
	});
	assert.deepEqual(loadThemes(storage), before);
});

it("allows saving and editing only with Plus, and says why when it is not", () => {
	assert.deepEqual(themeAccess(true), { allowed: true, note: undefined });
	// Free, or Plus that has ended: the answer is the same, a plain "no".
	assert.deepEqual(themeAccess(false), { allowed: false, note: "upgrade" });
	// Could not check: neither Plus nor free is assumed.
	assert.deepEqual(themeAccess(null), { allowed: false, note: "connect" });
	assert.deepEqual(themeAccess(undefined), { allowed: false, note: undefined });
});

// Security review of ticket 98, M1: on a device another Account used, its themes stay its own.
it("lets a name another Account's theme has, and saves an edit of that theme as a new one", () => {
	const storage = device();
	saveTheme(storage, draft);
	const theirs = loadThemes(storage).active;
	assert.ok(theirs);
	const elsewhere = new Set([theirs.id]);
	const edited = saveTheme(
		storage,
		{ ...theirs, picks: { light: { paper: "#000000" }, dark: {} } },
		elsewhere,
	);
	assert.ok(edited.ok);
	assert.notEqual(edited.active?.id, theirs.id);
	assert.deepEqual(loadThemes(storage).saved, [
		theirs,
		{
			...theirs,
			id: edited.active?.id,
			picks: { light: { paper: "#000000" }, dark: {} },
		},
	]);
	// Names still clash among the reader's own themes.
	assert.deepEqual(saveTheme(storage, { ...draft, name: "LINEN" }, elsewhere), {
		ok: false,
		reason: "taken",
	});
});

it("numbers a name two themes share on screen only, the smaller id keeping it", () => {
	const storage = device();
	storage.setItem(
		THEMES_KEY,
		JSON.stringify({
			saved: [
				{ ...draft, id: "b", name: "Linen" },
				{ ...draft, id: "a", name: "linen" },
				{ ...draft, id: "c", name: "Linen 2" },
			],
		}),
	);
	const { saved } = loadThemes(storage);
	assert.deepEqual(
		shownThemes(saved).map((each) => [each.id, each.name]),
		[
			["b", "Linen 3"],
			["a", "linen"],
			["c", "Linen 2"],
		],
	);
	assert.deepEqual(
		loadThemes(storage).saved.map((each) => each.name),
		["Linen", "linen", "Linen 2"],
	);
});

// Spec review (c)3: another tab may have deleted the theme a stale menu still lists.
it("ignores a theme to use that the list no longer holds", () => {
	const storage = device();
	saveTheme(storage, draft);
	const gone = loadThemes(storage).active;
	assert.ok(gone);
	chooseTheme(storage, "speeedy");
	deleteTheme(storage, gone.id);
	assert.equal(chooseTheme(storage, gone), undefined);
	assert.equal(readThemeChoice(storage).active, undefined);
	assert.equal(readThemeChoice(storage).family, "speeedy");
	assert.equal(chooseTheme(storage, "cozy"), "cozy");
});
