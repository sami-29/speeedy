import { describe, expect, it } from "vitest";
import {
	commandForKey,
	type KeyInput,
	nextMode,
	REWINDS,
	SHORTCUTS,
	SKIPS,
	WORD_REWIND,
} from "../src/lib/reader/shortcuts.ts";

const press = (key: string, extra: Partial<KeyInput> = {}): KeyInput => ({
	key,
	shiftKey: false,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	target: { tagName: "BODY" },
	...extra,
});

describe("reader keys", () => {
	it("Space and K play or pause", () => {
		expect(commandForKey(press(" "))).toEqual({ kind: "toggle" });
		expect(commandForKey(press("k"))).toEqual({ kind: "toggle" });
	});

	it("F enters or leaves the focus state, whatever the case", () => {
		expect(commandForKey(press("f"))).toEqual({ kind: "focus" });
		expect(commandForKey(press("F"))).toEqual({ kind: "focus" });
		expect(commandForKey(press("f", { ctrlKey: true }))).toBeUndefined();
	});

	it("Shift+S mutes or unmutes the sounds, and S alone does nothing", () => {
		expect(commandForKey(press("S", { shiftKey: true }))).toEqual({
			kind: "mute",
		});
		expect(commandForKey(press("s", { shiftKey: true }))).toEqual({
			kind: "mute",
		});
		expect(commandForKey(press("s"))).toBeUndefined();
		expect(
			commandForKey(press("S", { shiftKey: true, ctrlKey: true })),
		).toBeUndefined();
		expect(
			commandForKey(
				press("S", { shiftKey: true, target: { tagName: "TEXTAREA" } }),
			),
		).toBeUndefined();
		expect(SHORTCUTS.find((entry) => entry.id === "mute")?.keys).toEqual([
			"Shift",
			"S",
		]);
	});

	it("lists F among the shortcuts", () => {
		expect(SHORTCUTS.find((entry) => entry.id === "focus")?.keys).toEqual([
			"F",
		]);
	});

	it("H highlights the current sentence, whatever the case, and is listed in SHORTCUTS", () => {
		expect(commandForKey(press("h"))).toEqual({ kind: "highlight" });
		expect(commandForKey(press("H", { shiftKey: true }))).toEqual({
			kind: "highlight",
		});
		expect(commandForKey(press("h", { ctrlKey: true }))).toBeUndefined();
		expect(
			commandForKey(press("h", { target: { tagName: "INPUT" } })),
		).toBeUndefined();
		expect(SHORTCUTS.find((entry) => entry.id === "highlight")?.keys).toEqual([
			"H",
		]);
	});

	it("ArrowLeft goes back a sentence, Shift+ArrowLeft a paragraph", () => {
		expect(commandForKey(press("ArrowLeft"))).toEqual({
			kind: "back",
			unit: "sentence",
		});
		expect(commandForKey(press("ArrowLeft", { shiftKey: true }))).toEqual({
			kind: "back",
			unit: "paragraph",
		});
	});

	it("C goes back a chapter, whatever the case", () => {
		expect(commandForKey(press("c"))).toEqual({
			kind: "back",
			unit: "chapter",
		});
		expect(commandForKey(press("C", { shiftKey: true }))).toEqual({
			kind: "back",
			unit: "chapter",
		});
		expect(commandForKey(press("c", { ctrlKey: true }))).toBeUndefined();
	});

	it("ArrowRight skips a sentence, Shift+ArrowRight a paragraph, and ] a chapter", () => {
		expect(commandForKey(press("ArrowRight"))).toEqual({
			kind: "skip",
			unit: "sentence",
		});
		expect(commandForKey(press("ArrowRight", { shiftKey: true }))).toEqual({
			kind: "skip",
			unit: "paragraph",
		});
		expect(commandForKey(press("]"))).toEqual({
			kind: "skip",
			unit: "chapter",
		});
		expect(commandForKey(press("]", { ctrlKey: true }))).toBeUndefined();
		expect(
			commandForKey(press("]", { target: { tagName: "INPUT" } })),
		).toBeUndefined();
	});

	it("ArrowUp and ArrowDown change the speed by 10, by 50 with Shift", () => {
		expect(commandForKey(press("ArrowUp"))).toEqual({
			kind: "speed",
			delta: 10,
		});
		expect(commandForKey(press("ArrowDown"))).toEqual({
			kind: "speed",
			delta: -10,
		});
		expect(commandForKey(press("ArrowUp", { shiftKey: true }))).toEqual({
			kind: "speed",
			delta: 50,
		});
	});

	it("J goes back by the rewind step, whatever the case", () => {
		expect(commandForKey(press("j"))).toEqual({ kind: "back-words" });
		expect(commandForKey(press("J", { shiftKey: true }))).toEqual({
			kind: "back-words",
		});
		expect(commandForKey(press("j", { ctrlKey: true }))).toBeUndefined();
		expect(
			commandForKey(press("j", { target: { tagName: "INPUT" } })),
		).toBeUndefined();
	});

	it("M switches the Reading Mode and ? opens the shortcuts", () => {
		expect(commandForKey(press("m"))).toEqual({ kind: "mode", step: 1 });
		expect(commandForKey(press("M", { shiftKey: true }))).toEqual({
			kind: "mode",
			step: -1,
		});
		expect(commandForKey(press("?", { shiftKey: true }))).toEqual({
			kind: "help",
		});
	});

	it("ignores keys held with Ctrl, Meta or Alt", () => {
		expect(commandForKey(press(" ", { ctrlKey: true }))).toBeUndefined();
		expect(
			commandForKey(press("ArrowLeft", { metaKey: true })),
		).toBeUndefined();
		expect(commandForKey(press("m", { altKey: true }))).toBeUndefined();
	});

	it("ignores unknown keys", () => {
		expect(commandForKey(press("x"))).toBeUndefined();
		expect(commandForKey(press("Enter"))).toBeUndefined();
	});

	it("leaves typing alone in fields", () => {
		for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
			expect(
				commandForKey(press(" ", { target: { tagName } })),
			).toBeUndefined();
			expect(
				commandForKey(press("k", { target: { tagName } })),
			).toBeUndefined();
		}
		expect(
			commandForKey(
				press("k", { target: { tagName: "DIV", isContentEditable: true } }),
			),
		).toBeUndefined();
	});

	it("leaves Space and Enter to a focused button or link", () => {
		for (const tagName of ["BUTTON", "A", "SUMMARY"]) {
			expect(
				commandForKey(press(" ", { target: { tagName } })),
			).toBeUndefined();
		}
		expect(
			commandForKey(press("k", { target: { tagName: "BUTTON" } })),
		).toEqual({
			kind: "toggle",
		});
		expect(
			commandForKey(press("ArrowLeft", { target: { tagName: "BUTTON" } })),
		).toEqual({ kind: "back", unit: "sentence" });
	});

	it("leaves the arrows to a focused slider", () => {
		const slider = { tagName: "DIV", role: "slider" };
		expect(commandForKey(press("ArrowUp", { target: slider }))).toBeUndefined();
		expect(
			commandForKey(press("ArrowLeft", { target: slider })),
		).toBeUndefined();
		expect(
			commandForKey(press("ArrowRight", { target: slider })),
		).toBeUndefined();
		expect(
			commandForKey(press("ArrowRight", { shiftKey: true, target: slider })),
		).toBeUndefined();
		expect(commandForKey(press("k", { target: slider }))).toEqual({
			kind: "toggle",
		});
	});
});

describe("shortcut list", () => {
	it("names every key the reader answers to", () => {
		const keys = SHORTCUTS.flatMap((shortcut) => shortcut.keys);
		for (const key of ["Space", "←", "→", "]", "↑", "↓", "M", "?"]) {
			expect(keys).toContain(key);
		}
	});
});

describe("rewinds", () => {
	it("are one entry per unit, each with a key in the shortcut list", () => {
		expect(REWINDS.map((rewind) => rewind.unit)).toEqual([
			"sentence",
			"paragraph",
			"chapter",
		]);
		const ids = SHORTCUTS.map((shortcut) => shortcut.id);
		for (const rewind of REWINDS) expect(ids).toContain(rewind.shortcut);
	});

	it("name the key that does the same, for assistive technology", () => {
		expect(REWINDS.map((rewind) => rewind.keyshortcuts)).toEqual([
			"ArrowLeft",
			"Shift+ArrowLeft",
			"C",
		]);
	});

	it("list the keys the reader answers to", () => {
		const entry = (id: string) =>
			SHORTCUTS.find((shortcut) => shortcut.id === id);
		expect(entry("back")?.keys).toEqual(["←"]);
		expect(entry("back_paragraph")?.keys).toEqual(["Shift", "←"]);
		expect(entry("back_chapter")?.keys).toEqual(["C"]);
		expect(entry("back_words")?.keys).toEqual(["J"]);
	});

	it("name the key of the rewind by words, for assistive technology", () => {
		expect(WORD_REWIND.keyshortcuts).toBe("J");
		expect(SHORTCUTS.map((shortcut) => shortcut.id)).toContain(
			WORD_REWIND.shortcut,
		);
	});
});

describe("skips", () => {
	it("cover paragraph and chapter with shortcuts listed in SHORTCUTS", () => {
		expect(SKIPS.map((entry) => entry.unit)).toEqual(["paragraph", "chapter"]);
		expect(SKIPS.map((entry) => entry.keyshortcuts)).toEqual([
			"Shift+ArrowRight",
			"]",
		]);
		const ids = SHORTCUTS.map((shortcut) => shortcut.id);
		for (const entry of SKIPS) expect(ids).toContain(entry.shortcut);
		const shortcut = (id: string) =>
			SHORTCUTS.find((item) => item.id === id)?.keys;
		expect(shortcut("skip")).toEqual(["→"]);
		expect(shortcut("skip_paragraph")).toEqual(["Shift", "→"]);
		expect(shortcut("skip_chapter")).toEqual(["]"]);
	});
});

describe("switching modes", () => {
	it("steps through the modes and wraps around", () => {
		const ids = ["rsvp", "pacer", "listen"];
		expect(nextMode(ids, "rsvp", 1)).toBe("pacer");
		expect(nextMode(ids, "listen", 1)).toBe("rsvp");
		expect(nextMode(ids, "rsvp", -1)).toBe("listen");
	});

	it("stays put with one mode, or an unknown one", () => {
		expect(nextMode(["rsvp"], "rsvp", 1)).toBe("rsvp");
		expect(nextMode(["rsvp", "pacer"], "gone", 1)).toBe("rsvp");
	});
});
