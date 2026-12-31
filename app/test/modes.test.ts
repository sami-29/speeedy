import { expect, it } from "vitest";
import {
	DISPLAY_SETTING_IDS,
	TEXT_SETTING_IDS,
} from "../src/lib/reader/display/settings.ts";
import {
	pausesWhenHidden,
	readerModes,
	settingsShown,
	voiceSwitch,
} from "../src/lib/reader/modes.ts";

it("registers RSVP as a mode through the registry", () => {
	const rsvp = readerModes.get("rsvp");
	expect(rsvp).toMatchObject({
		kind: "mode",
		id: "rsvp",
		analyticsValue: "rsvp",
		clock: "timer",
	});
	expect(readerModes.modes().map((mode) => mode.id)).toContain("rsvp");
});

it("loads the view lazily, so the registry itself has no component code", () => {
	const rsvp = readerModes.get("rsvp");
	expect(typeof rsvp?.view).toBe("function");
});

it("registers Pacer through the same registry, after RSVP", () => {
	expect(readerModes.get("pacer")).toMatchObject({
		kind: "mode",
		id: "pacer",
		analyticsValue: "pacer",
		clock: "timer",
	});
	expect(readerModes.modes().map((mode) => mode.id)).toEqual([
		"rsvp",
		"pacer",
		"ticker",
		"listen",
	]);
});

it("drives Pacer with the timer Clock and the same pacing rules as RSVP", () => {
	const rsvp = readerModes.get("rsvp");
	const pacer = readerModes.get("pacer");
	expect(pacer?.pacingRules).toEqual(rsvp?.pacingRules);
	// The same settings, less the paused view (Pacer always shows the whole text), the
	// start countdown (a count needs the single word's stage) and the display settings that
	// draw that one word. Running text takes the face, size and spacing.
	const wordOnly = [
		"pauseView",
		"countdown",
		...DISPLAY_SETTING_IDS.filter(
			(id) => !(TEXT_SETTING_IDS as readonly string[]).includes(id),
		),
	];
	expect(pacer?.settingsUsed).toEqual(
		rsvp?.settingsUsed.filter(
			(id) => !(wordOnly as readonly string[]).includes(id),
		),
	);
	expect(typeof pacer?.view).toBe("function");
});

it("pauses the visual modes on a hidden tab, and leaves audio modes playing", () => {
	expect(pausesWhenHidden({ clock: "timer" })).toBe(true);
	expect(pausesWhenHidden({ clock: "audio" })).toBe(false);
	expect(pausesWhenHidden({ clock: "web-speech" })).toBe(false);
	for (const id of ["rsvp", "pacer", "ticker"]) {
		const mode = readerModes.get(id);
		expect(mode && pausesWhenHidden(mode)).toBe(true);
	}
});

it("registers Ticker through the same registry, on the timer Clock with Pacer's pacing", () => {
	const pacer = readerModes.get("pacer");
	const ticker = readerModes.get("ticker");
	expect(ticker).toMatchObject({
		kind: "mode",
		id: "ticker",
		analyticsValue: "ticker",
		clock: "timer",
	});
	expect(ticker?.pacingRules).toEqual(pacer?.pacingRules);
	expect(ticker?.settingsUsed).toEqual(pacer?.settingsUsed);
	expect(typeof ticker?.view).toBe("function");
});

it("registers Listen through the same registry, on the Web Speech Clock", () => {
	const listen = readerModes.get("listen");
	expect(listen).toMatchObject({
		kind: "mode",
		id: "listen",
		analyticsValue: "listen",
		clock: "web-speech",
	});
	expect(typeof listen?.view).toBe("function");
});

it("keeps Listen playing on a hidden tab", () => {
	const listen = readerModes.get("listen");
	expect(listen && pausesWhenHidden(listen)).toBe(false);
});

it("paces Listen by the voice: no pacing rules, and no reading speed among its settings", () => {
	const listen = readerModes.get("listen");
	expect(listen?.pacingRules).toEqual([]);
	expect(listen?.settingsUsed).not.toContain("wpm");
	expect(listen?.settingsUsed).toEqual(
		expect.arrayContaining(["voice", "voiceRate"]),
	);
});

it("gives the visual modes every pacing setting: the pauses, the ramp with its target and length, the rewind step", () => {
	for (const id of ["rsvp", "pacer", "ticker"]) {
		expect(readerModes.get(id)?.settingsUsed, id).toEqual(
			expect.arrayContaining([
				"smartSpeed",
				"punctuationPauses",
				"sentencePause",
				"paragraphPause",
				"commaPause",
				"asidePause",
				"speedRamp",
				"rampTarget",
				"rampLength",
				"rewindStep",
			]),
		);
	}
});

it("offers the start countdown in RSVP only", () => {
	expect(readerModes.get("rsvp")?.settingsUsed).toContain("countdown");
	expect(readerModes.get("pacer")?.settingsUsed).not.toContain("countdown");
	expect(readerModes.get("listen")?.settingsUsed).not.toContain("countdown");
});

it("offers going back to the sentence after a pause in every Reading Mode", () => {
	for (const id of ["rsvp", "pacer", "ticker", "listen"]) {
		expect(readerModes.get(id)?.settingsUsed, id).toContain("backToSentence");
	}
});

it("shows Listen's One-word view the settings that draw its word, and no WPM", () => {
	const listen = readerModes.get("listen");
	if (!listen) throw new Error("Listen is registered");
	expect(settingsShown(listen, "fulltext")).toEqual(listen.settingsUsed);
	const word = settingsShown(listen, "word");
	for (const id of listen.settingsUsed) expect(word).toContain(id);
	for (const id of [
		"pauseView",
		"orpMark",
		"orpColour",
		"bionic",
		"fontWeight",
	])
		expect(word).toContain(id);
	// One word at a time, at the voice's pace, never faded.
	for (const id of [
		"wpm",
		"chunkSize",
		"peripheral",
		"peripheralCount",
		"fadeWords",
		"countdown",
	])
		expect(word).not.toContain(id);
	expect(new Set(word).size).toBe(word.length);
	const rsvp = readerModes.get("rsvp");
	if (!rsvp) throw new Error("RSVP is registered");
	expect(settingsShown(rsvp, "word")).toEqual(rsvp.settingsUsed);
});

it("offers the Voice button in RSVP and the way back in Listen, and nothing in the other modes", () => {
	const all = [
		{ id: "rsvp" },
		{ id: "pacer" },
		{ id: "ticker" },
		{ id: "listen" },
	];
	expect(voiceSwitch(all, "rsvp")).toEqual({ to: "listen" });
	expect(voiceSwitch(all, "listen")).toEqual({ to: "rsvp" });
	expect(voiceSwitch(all, "pacer")).toBeUndefined();
	expect(voiceSwitch(all, "ticker")).toBeUndefined();
});

it("offers neither when the mode switch does not offer both RSVP and Listen", () => {
	expect(
		voiceSwitch([{ id: "rsvp" }, { id: "pacer" }], "rsvp"),
	).toBeUndefined();
	expect(voiceSwitch([{ id: "listen" }], "listen")).toBeUndefined();
	expect(voiceSwitch([], "rsvp")).toBeUndefined();
});
