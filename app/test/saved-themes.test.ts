import assert from "node:assert/strict";
import { it } from "vitest";
import {
	chooseTheme,
	deleteTheme,
	loadThemes,
	readThemeChoice,
	saveTheme,
	THEMES_KEY,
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
