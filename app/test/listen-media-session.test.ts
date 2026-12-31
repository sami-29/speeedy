import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createSpeechClock,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import {
	attachMediaSession,
	type MediaDevice,
	silentWav,
} from "../src/lib/reader/listen/media-session.ts";

const DOC: Document = {
	version: 1,
	blocks: [
		{ kind: "paragraph", text: "One two. Three four. Five six.", spans: [] },
	],
};

function fakeDevice({ refuses = [] as string[], blocked = false } = {}) {
	const handlers = new Map<string, () => void>();
	const sound = { playing: false };
	const device: MediaDevice = {
		session: {
			metadata: null,
			playbackState: "none",
			setActionHandler(action, handler) {
				if (refuses.includes(action)) throw new TypeError("not supported");
				if (handler) handlers.set(action, handler);
				else handlers.delete(action);
			},
		},
		metadata: (init) => ({ ...init }),
		keepAlive: {
			play() {
				if (blocked) return Promise.reject(new Error("NotAllowedError"));
				sound.playing = true;
				return Promise.resolve();
			},
			pause() {
				sound.playing = false;
			},
		},
	};
	const press = (action: string) => {
		const handler = handlers.get(action);
		if (!handler) throw new Error(`no handler for ${action}`);
		handler();
	};
	return { device, handlers, sound, press };
}

function setup(options: Parameters<typeof fakeDevice>[0] = {}) {
	const clock = createSpeechClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(DOC, { wpm: 300 }),
	});
	const fake = fakeDevice(options);
	const stop = attachMediaSession({
		engine,
		title: "A long walk",
		artist: "Speeedy",
		device: fake.device,
	});
	return { clock, engine, stop, ...fake };
}

describe("Listen's Media Session", () => {
	it("names the text to the device", () => {
		const { device } = setup();
		expect(device.session.metadata).toEqual({
			title: "A long walk",
			artist: "Speeedy",
		});
	});

	it("offers play, pause and both seeks", () => {
		const { handlers } = setup();
		expect([...handlers.keys()].sort()).toEqual([
			"pause",
			"play",
			"seekbackward",
			"seekforward",
		]);
	});

	it("plays and pauses the reader, and says which it is doing", () => {
		const { engine, device, sound, press } = setup();
		press("play");
		expect(engine.playing).toBe(true);
		expect(device.session.playbackState).toBe("playing");
		expect(sound.playing).toBe(true);
		press("pause");
		expect(engine.playing).toBe(false);
		expect(device.session.playbackState).toBe("paused");
		expect(sound.playing).toBe(false);
	});

	it("starts the reader's way when given one, so a long pause goes back to the sentence", () => {
		const engine = createEngine({
			clock: createSpeechClock(),
			timeline: buildTimeline(DOC, { wpm: 300 }),
		});
		const fake = fakeDevice();
		const starts: string[] = [];
		const stop = attachMediaSession({
			engine,
			play: () => {
				starts.push("reader");
				engine.play();
			},
			title: "A long walk",
			artist: "Speeedy",
			device: fake.device,
		});
		fake.press("play");
		expect(starts).toEqual(["reader"]);
		expect(engine.playing).toBe(true);
		stop();
	});

	it("says it is paused once the text ends", () => {
		const { clock, engine, device, sound } = setup();
		engine.play();
		clock.advance(60_000);
		expect(engine.playing).toBe(false);
		expect(device.session.playbackState).toBe("paused");
		expect(sound.playing).toBe(false);
	});

	it("seeks a sentence forward and back", () => {
		const { engine, press } = setup();
		press("seekforward");
		expect(engine.position).toEqual({ block: 0, offset: "One two. ".length });
		press("seekforward");
		expect(engine.position).toEqual({
			block: 0,
			offset: "One two. Three four. ".length,
		});
		// From the last sentence there is nowhere further on.
		press("seekforward");
		expect(engine.position).toEqual({
			block: 0,
			offset: "One two. Three four. ".length,
		});
		press("seekbackward");
		expect(engine.position).toEqual({ block: 0, offset: "One two. ".length });
	});

	it("hands everything back when Listen goes", () => {
		const { engine, device, handlers, sound, stop } = setup();
		engine.play();
		stop();
		expect(handlers.size).toBe(0);
		expect(device.session.metadata).toBeNull();
		expect(device.session.playbackState).toBe("none");
		expect(sound.playing).toBe(false);
		engine.pause();
		engine.play();
		expect(device.session.playbackState).toBe("none");
		expect(sound.playing).toBe(false);
	});

	it("goes on without a control the browser does not know", () => {
		const { handlers, stop } = setup({ refuses: ["seekforward"] });
		expect(handlers.has("play")).toBe(true);
		expect(stop).not.toThrow();
	});

	it("goes on when the browser will not start the silent sound", async () => {
		const { engine, device } = setup({ blocked: true });
		engine.play();
		await Promise.resolve();
		expect(device.session.playbackState).toBe("playing");
	});

	it("does nothing where the browser has no Media Session", () => {
		const engine = createEngine({
			clock: createSpeechClock(),
			timeline: buildTimeline(DOC, { wpm: 300 }),
		});
		const stop = attachMediaSession({
			engine,
			title: "A long walk",
			artist: "Speeedy",
			device: undefined,
		});
		engine.play();
		expect(stop).not.toThrow();
	});
});

describe("the silent sound", () => {
	it("is a WAV of silence long enough for Chrome to show controls for it", () => {
		const bytes = silentWav();
		const view = new DataView(bytes.buffer);
		const text = (at: number) =>
			String.fromCharCode(...bytes.subarray(at, at + 4));
		expect(text(0)).toBe("RIFF");
		expect(text(8)).toBe("WAVE");
		const byteRate = view.getUint32(28, true);
		const length = view.getUint32(40, true);
		expect(length).toBe(bytes.length - 44);
		expect(length / byteRate).toBeGreaterThanOrEqual(10);
		// 8-bit PCM is silent at 128.
		expect(new Set(bytes.subarray(44))).toEqual(new Set([128]));
	});
});
