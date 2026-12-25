// One check of a Custom Theme, for the app and the Worker (ticket 98): what Sync stores for an
// Account is held to exactly this shape, and anything else is refused.
import { describe, expect, it } from "vitest";
import {
	cleanThemeName,
	DELETED_THEME,
	isCustomTheme,
	isDeletedTheme,
	isThemeId,
	MAX_THEME_NAME,
	THEME_FAMILIES,
	themeIdOf,
	themeKey,
	themeNameKey,
} from "../src/index.ts";

const theme = {
	name: "Linen",
	family: "cozy",
	picks: { light: { paper: "#fef3dd", ink: "#1E2A24" }, dark: {} },
};

describe("a Custom Theme's value", () => {
	it("takes a known starting Theme, #rrggbb colours and a name within the limit", () => {
		expect(isCustomTheme(theme)).toBe(true);
		for (const family of THEME_FAMILIES)
			expect(isCustomTheme({ ...theme, family })).toBe(true);
		expect(
			isCustomTheme({
				...theme,
				name: "L".repeat(MAX_THEME_NAME),
				picks: {
					light: {
						paper: "#000000",
						ink: "#ffffff",
						accent: "#abcdef",
						red: "#123456",
					},
					dark: { paper: "#111111" },
				},
			}),
		).toBe(true);
	});

	it("refuses an unknown starting Theme", () => {
		for (const family of ["night", "Speeedy", "", null, 1, "__proto__"])
			expect(isCustomTheme({ ...theme, family }), String(family)).toBe(false);
	});

	it("refuses colours that are not #rrggbb", () => {
		for (const paper of [
			"#fff",
			"fef3dd",
			"#fef3dd ",
			"#fef3ddaa",
			"red",
			"rgb(0,0,0)",
			"#gggggg",
			"url(x)",
			"#fef3dd;color:red",
			1,
			null,
		])
			expect(
				isCustomTheme({
					...theme,
					picks: { light: { paper }, dark: {} },
				}),
				String(paper),
			).toBe(false);
	});

	it("refuses names that are blank, padded, too long or not plain text", () => {
		for (const name of [
			"",
			" ",
			" Linen",
			"Linen ",
			"L".repeat(MAX_THEME_NAME + 1),
			"Line\nn",
			"Tab\there",
			"Nul\u0000",
			"Line\u2028break",
			"Lone \ud800 half",
			7,
			null,
			undefined,
		])
			expect(isCustomTheme({ ...theme, name }), JSON.stringify(name)).toBe(
				false,
			);
	});

	it("keeps markup in a name as text: it is never refused for looking like HTML", () => {
		expect(isCustomTheme({ ...theme, name: "<img src=x onerror=1>" })).toBe(
			true,
		);
		expect(isCustomTheme({ ...theme, name: "Ünïcode 🎨" })).toBe(true);
	});

	it("refuses unknown fields at every level, and prototype-named keys", () => {
		const cases: unknown[] = [
			{ ...theme, id: "x" },
			{ ...theme, extra: 1 },
			{ ...theme, picks: { ...theme.picks, sepia: {} } },
			{
				...theme,
				picks: { light: { paper: "#000000", rule: "#000000" }, dark: {} },
			},
			JSON.parse(
				'{"name":"A","family":"cozy","picks":{"light":{},"dark":{}},"__proto__":{"x":1}}',
			),
			JSON.parse(
				'{"name":"A","family":"cozy","picks":{"light":{"__proto__":"#000000"},"dark":{}}}',
			),
			JSON.parse(
				'{"name":"A","family":"cozy","picks":{"light":{},"dark":{},"constructor":{}}}',
			),
			{ ...theme, picks: { light: {} } },
			{ name: "A", family: "cozy" },
			{ ...theme, picks: [] },
			{ ...theme, picks: { light: [], dark: {} } },
			Object.assign(Object.create({ inherited: true }), theme),
			[],
			"Linen",
			null,
			undefined,
		];
		for (const value of cases)
			expect(isCustomTheme(value), JSON.stringify(value)).toBe(false);
	});

	it("refuses a value with accessors or hidden keys, not only plain data", () => {
		const hidden = structuredClone(theme);
		Object.defineProperty(hidden, "secret", { value: 1, enumerable: false });
		expect(isCustomTheme(hidden)).toBe(false);
		const getter = structuredClone(theme);
		Object.defineProperty(getter, "name", {
			get: () => "Linen",
			enumerable: true,
		});
		expect(isCustomTheme(getter)).toBe(false);
		const symbol = { ...structuredClone(theme), [Symbol("x")]: 1 };
		expect(isCustomTheme(symbol)).toBe(false);
	});
});

describe("a deleted Custom Theme", () => {
	it("is exactly the deleted marker", () => {
		expect(isDeletedTheme(DELETED_THEME)).toBe(true);
		expect(isDeletedTheme({ deleted: true })).toBe(true);
		for (const value of [
			{ deleted: false },
			{ deleted: 1 },
			{ deleted: true, name: "A" },
			{},
			true,
			null,
			theme,
		])
			expect(isDeletedTheme(value), JSON.stringify(value)).toBe(false);
		expect(isCustomTheme(DELETED_THEME)).toBe(false);
	});
});

describe("a Custom Theme's id and setting key", () => {
	it("accepts the ids the app makes and refuses anything else", () => {
		expect(isThemeId(crypto.randomUUID())).toBe(true);
		expect(isThemeId("t1")).toBe(true);
		for (const id of [
			"",
			" t1",
			"a/b",
			"a:b",
			"__proto__ x",
			"x".repeat(65),
			"<script>",
			"__proto__",
			"constructor",
			"prototype",
			1,
			null,
		])
			expect(isThemeId(id), String(id)).toBe(false);
	});

	it("names one setting per theme, and reads the id back only from a valid key", () => {
		const id = crypto.randomUUID();
		expect(themeKey(id)).toBe(`customTheme:${id}`);
		expect(themeIdOf(themeKey(id))).toBe(id);
		for (const key of [
			"customTheme:",
			"customTheme:a b",
			"customtheme:a",
			"wpm",
			"customTheme:__proto__/x",
			`customTheme:${"x".repeat(65)}`,
		])
			expect(themeIdOf(key), key).toBeUndefined();
	});
});

describe("a theme name as the reader types it", () => {
	it("is trimmed, held to the limit and cleared of characters that are not text", () => {
		expect(cleanThemeName("  Linen  ")).toBe("Linen");
		expect(cleanThemeName("Line\nn\tx")).toBe("Line n x");
		expect(cleanThemeName("L".repeat(60))).toBe("L".repeat(MAX_THEME_NAME));
		// Cut at the limit without splitting an emoji in two.
		const cut = cleanThemeName(`${"L".repeat(39)}🎨`);
		expect(cut).toBe("L".repeat(39));
		expect(cleanThemeName("a\ud800b")).toBe("ab");
		for (const raw of ["Linen", "  x  ", "Line\nn", "L".repeat(60), "a\ud800"])
			expect(isCustomTheme({ ...theme, name: cleanThemeName(raw) }), raw).toBe(
				true,
			);
	});

	it("compares names the same way on every device: case and composition aside", () => {
		expect(themeNameKey("Linen")).toBe(themeNameKey("LINEN"));
		expect(themeNameKey("Caf\u00e9")).toBe(themeNameKey("Cafe\u0301"));
		expect(themeNameKey("Café")).not.toBe(themeNameKey("Cafe"));
	});
});
