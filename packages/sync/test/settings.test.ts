import { describe, expect, it } from "vitest";
import {
	applyPush,
	isSettingValue,
	type Push,
	SYNCED_SETTINGS,
	SyncError,
} from "../src/index.ts";
import { server } from "./fixtures.ts";

const push = (settings: Push["settings"]): Push => ({
	documents: [],
	uploads: [],
	tombstones: [],
	sessions: [],
	settings,
	dailyGoalChanges: [],
	trainingResults: [],
});

describe("the settings that sync (ticket 49)", () => {
	it("are the reading preferences and the Library line, never the device's own", () => {
		for (const key of [
			"libraryLineHidden",
			"wpm",
			"chunkSize",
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
			"orpMark",
			"bionic",
			"dyslexiaFont",
		])
			expect(SYNCED_SETTINGS, key).toContain(key);
		// Theme, text size and the face stay on the device.
		for (const key of [
			"theme",
			"textSize",
			"fontFamily",
			"tint",
			"pivotOffset",
		])
			expect(SYNCED_SETTINGS, key).not.toContain(key);
	});

	it("each hold one kind of value", () => {
		expect(isSettingValue("wpm", 320)).toBe(true);
		expect(isSettingValue("wpm", "fast")).toBe(false);
		expect(isSettingValue("wpm", Number.NaN)).toBe(false);
		expect(isSettingValue("wpm", -5)).toBe(false);
		expect(isSettingValue("wpm", 1e9)).toBe(false);
		expect(isSettingValue("sentencePause", 2.5)).toBe(true);
		expect(isSettingValue("smartSpeed", true)).toBe(true);
		expect(isSettingValue("smartSpeed", 1)).toBe(false);
		expect(isSettingValue("libraryLineHidden", false)).toBe(true);
		expect(isSettingValue("libraryLineHidden", { nested: true })).toBe(false);
		expect(isSettingValue("theme", "dark")).toBe(false);
		expect(isSettingValue("__proto__", true)).toBe(false);
	});

	it("refuse a push whose synced setting holds the wrong kind of value", () => {
		const start = server();
		const wrongKinds: Push["settings"][] = [
			{ wpm: { value: "fast", changedAt: 1 } },
			{ dyslexiaFont: { value: "yes", changedAt: 1 } },
			{ chunkSize: { value: null, changedAt: 1 } },
		];
		for (const bad of wrongKinds) {
			let caught: unknown;
			try {
				applyPush(start, push(bad));
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(SyncError);
		}
		const merged = applyPush(
			start,
			push({ wpm: { value: 400, changedAt: 1 } }),
		);
		expect(merged.server.settings.wpm).toEqual({ value: 400, changedAt: 1 });
	});
});

describe("the Listen preferences that sync (ticket 49, issue 56)", () => {
	it("are the Server Voice and the voice speed, never the Device Voice", () => {
		expect(SYNCED_SETTINGS).toContain("serverVoice");
		expect(SYNCED_SETTINGS).toContain("voiceRate");
		// Listen keeps the Device or browser voice in `voices`, which never syncs.
		expect(SYNCED_SETTINGS).not.toContain("voices");
		expect(SYNCED_SETTINGS).not.toContain("voice");
	});

	it("hold only a known Server Voice id", () => {
		expect(isSettingValue("serverVoice", "af_heart")).toBe(true);
		expect(isSettingValue("serverVoice", "bm_george")).toBe(true);
		// A Device Voice's URI, a Server Voice's URI, anything unknown, and other kinds.
		expect(isSettingValue("serverVoice", "Google UK English Female")).toBe(
			false,
		);
		expect(isSettingValue("serverVoice", "speeedy:server/af_heart")).toBe(
			false,
		);
		expect(isSettingValue("serverVoice", "af_unknown")).toBe(false);
		expect(isSettingValue("serverVoice", "")).toBe(false);
		expect(isSettingValue("serverVoice", null)).toBe(false);
		expect(isSettingValue("serverVoice", 1)).toBe(false);
		expect(isSettingValue("serverVoice", "toString")).toBe(false);
	});

	it("hold a voice speed as a number", () => {
		expect(isSettingValue("voiceRate", 1.2)).toBe(true);
		expect(isSettingValue("voiceRate", "1.2")).toBe(false);
		expect(isSettingValue("voiceRate", Number.POSITIVE_INFINITY)).toBe(false);
	});

	it("refuse a push naming a voice the server does not have", () => {
		let caught: unknown;
		try {
			applyPush(
				server(),
				push({ serverVoice: { value: "Samantha", changedAt: 1 } }),
			);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(SyncError);
		const merged = applyPush(
			server(),
			push({ serverVoice: { value: "af_heart", changedAt: 2 } }),
		);
		expect(merged.server.settings.serverVoice).toEqual({
			value: "af_heart",
			changedAt: 2,
		});
	});
});
