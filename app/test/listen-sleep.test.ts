import type { Document, Position } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createSpeechClock,
	findChapters,
} from "@speeedy/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioSystem } from "../src/lib/audio/system.ts";
import { createPositionSaver } from "../src/lib/library/position-saver.ts";
import { createListener } from "../src/lib/reader/listen/listener.ts";
import {
	createSleepTimer,
	createVoiceFade,
	SLEEP_FADE_S,
	SLEEP_MINUTES,
} from "../src/lib/reader/listen/sleep.ts";
import type {
	Speaker,
	SpeakHandlers,
} from "../src/lib/reader/listen/speaker.ts";
import { createKokoroSpeaker } from "../src/lib/voice/kokoro-speaker.ts";
import {
	type FakeGain,
	type FakeNode,
	type FakeSource,
	fakeContexts,
	memoryStorage,
} from "./fake-audio.ts";

const MINUTE = 60_000;

const paragraphs = (...texts: string[]): Document => ({
	version: 1,
	blocks: texts.map((text) => ({ kind: "paragraph", text, spans: [] })),
});

/** Two chapters, each a heading and a paragraph. */
const chaptered = (first: string, second: string): Document => ({
	version: 1,
	blocks: [
		{ kind: "heading", level: 1, text: "Alpha", spans: [] },
		{ kind: "paragraph", text: first, spans: [] },
		{ kind: "heading", level: 1, text: "Omega", spans: [] },
		{ kind: "paragraph", text: second, spans: [] },
	],
});

/** The gain of what a voice plays into. */
const gainInto = (audio: { buses: { voice: unknown } | undefined }) => {
	const { voice } = audio.buses as { voice: unknown };
	return (voice as FakeGain).gain;
};

/** A Speaker whose sentences the test speaks, word by word. */
function fakeSpeaker() {
	const texts: string[] = [];
	let active: { text: string; handlers: SpeakHandlers } | undefined;
	const speaker: Speaker = {
		speak(job, handlers) {
			texts.push(job.text);
			active = { text: job.text, handlers };
		},
		cancel() {
			active = undefined;
		},
	};
	return {
		speaker,
		texts,
		get current() {
			return active;
		},
		boundary(charIndex: number) {
			active?.handlers.boundary(charIndex);
		},
		end() {
			active?.handlers.end();
		},
	};
}

/**
 * Listen on a document, with the Position saver the reader page uses, a real AudioSystem on a
 * fake context, and the sleep timer on top.
 */
async function setup(doc: Document) {
	const contexts = fakeContexts();
	const audio = createAudioSystem({
		createContext: contexts.create,
		storage: memoryStorage(),
		hasUserActivation: () => true,
	});
	await audio.unlock();
	const clock = createSpeechClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(doc, { wpm: 300 }),
		chapters: findChapters(doc),
	});
	const speech = fakeSpeaker();
	const saves: Position[] = [];
	const saver = createPositionSaver({
		save: async (position) => saves.push(position),
		progress: () => 0.5,
		intervalMs: 1e9,
	});
	engine.on("pause", ({ position }) => saver.record(position, true));
	const fade = createVoiceFade(audio);
	// Registered before the Listener's, as the reader page's saver is.
	const listener = createListener({
		engine,
		document: doc,
		clock,
		speaker: speech.speaker,
	});
	const sleep = createSleepTimer({
		engine,
		chapters: findChapters(doc),
		fade,
	});
	const context = contexts.last;
	/** The gain the voices play into, on their way to the voice bus. */
	const fadeGain = () => gainInto(fade.audio);
	/** Wall time and the audio context's time pass together. */
	const pass = (ms: number) => {
		context.currentTime += ms / 1000;
		vi.advanceTimersByTime(ms);
	};
	return {
		audio,
		context,
		engine,
		speech,
		listener,
		sleep,
		fade,
		fadeGain,
		saves,
		pass,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("window", {
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});
	vi.stubGlobal("document", {
		visibilityState: "visible",
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const TEXT = paragraphs("One two three four. Five six.");

describe("the sleep timer's lengths", () => {
	it("offers 15, 30 and 45 minutes and 1 hour", () => {
		expect(SLEEP_MINUTES).toEqual([15, 30, 45, 60]);
		expect(SLEEP_FADE_S).toBe(10);
	});

	it.each([15, 30, 45, 60] as const)(
		"stops after %i minutes, not before",
		async (minutes) => {
			const { engine, sleep, pass } = await setup(TEXT);
			engine.play();
			sleep.set(minutes);
			pass(minutes * MINUTE - 1);
			expect(engine.playing).toBe(true);
			pass(1);
			expect(engine.playing).toBe(false);
			expect(sleep.choice).toBe("off");
		},
	);

	it("does nothing while off", async () => {
		const { engine, pass, fadeGain } = await setup(TEXT);
		engine.play();
		pass(120 * MINUTE);
		expect(engine.playing).toBe(true);
		expect(fadeGain().scheduled).toEqual([]);
	});
});

describe("the sleep timer's end", () => {
	it("fades the voice to silence over the last 10 seconds, then pauses on the word and saves the Position", async () => {
		const { context, engine, speech, sleep, fadeGain, saves, pass } =
			await setup(TEXT);
		engine.play();
		sleep.set(15);
		pass(5 * MINUTE);
		// The voice is on "three".
		speech.boundary("One two ".length);
		pass(15 * MINUTE - 5 * MINUTE - 10_001);
		expect(fadeGain().scheduled).toEqual([]);
		pass(1);
		const now = context.currentTime;
		expect(fadeGain().scheduled).toEqual([
			{ type: "set", value: 1, time: now },
			{ type: "ramp", value: 0, time: now + 10 },
		]);
		expect(engine.playing).toBe(true);
		pass(10_000);
		expect(engine.playing).toBe(false);
		const word = { block: 0, offset: "One two ".length };
		expect(engine.position).toEqual(word);
		expect(saves.at(-1)).toEqual(word);
		// Ready for the next Play: the voice is back to full.
		expect(fadeGain().settled).toBe(1);
	});

	it("says how many whole minutes are left", async () => {
		const { engine, sleep, pass } = await setup(TEXT);
		const seen: (number | null)[] = [];
		sleep.subscribe(() => seen.push(sleep.minutesLeft));
		engine.play();
		sleep.set(15);
		expect(sleep.minutesLeft).toBe(15);
		pass(MINUTE);
		expect(sleep.minutesLeft).toBe(14);
		pass(13 * MINUTE + 30_000);
		expect(sleep.minutesLeft).toBe(1);
		pass(30_000);
		expect(sleep.minutesLeft).toBeNull();
		expect(seen).toContain(14);
		expect(seen.at(-1)).toBeNull();
	});

	it("turned off in the fade, brings the voice back and does not stop", async () => {
		const { engine, sleep, fadeGain, pass } = await setup(TEXT);
		engine.play();
		sleep.set(15);
		pass(15 * MINUTE - 4_000);
		expect(fadeGain().settled).toBe(0);
		sleep.set("off");
		expect(fadeGain().settled).toBe(1);
		pass(MINUTE);
		expect(engine.playing).toBe(true);
	});

	it("leaving Listen brings the voice back and stops nothing", async () => {
		const { engine, sleep, fadeGain, pass } = await setup(TEXT);
		engine.play();
		sleep.set(15);
		pass(15 * MINUTE - 4_000);
		sleep.dispose();
		expect(fadeGain().settled).toBe(1);
		pass(MINUTE);
		expect(engine.playing).toBe(true);
	});

	it("runs out while the reader is paused, and is spent", async () => {
		const { engine, sleep, pass } = await setup(TEXT);
		sleep.set(15);
		pass(16 * MINUTE);
		expect(sleep.choice).toBe("off");
		engine.play();
		pass(MINUTE);
		expect(engine.playing).toBe(true);
	});

	it("catches up on the next word when a hidden page held its timers back", async () => {
		const { engine, speech, sleep, saves } = await setup(TEXT);
		engine.play();
		sleep.set(15);
		// Time passes, but no timer fires.
		vi.setSystemTime(Date.now() + 20 * MINUTE);
		speech.boundary("One ".length);
		expect(engine.playing).toBe(false);
		expect(saves.at(-1)).toEqual({ block: 0, offset: "One ".length });
	});
});

describe("end of chapter", () => {
	it("pauses where the next chapter starts, before the voice says it", async () => {
		const doc = chaptered("One two. Three four.", "Five six.");
		const { engine, speech, listener, sleep, saves } = await setup(doc);
		sleep.set("chapter");
		engine.play();
		speech.end();
		speech.end();
		expect(engine.playing).toBe(true);
		speech.end();
		expect(engine.playing).toBe(false);
		expect(engine.position).toEqual({ block: 2, offset: 0 });
		expect(saves.at(-1)).toEqual({ block: 2, offset: 0 });
		expect(speech.texts).toEqual(["Alpha", "One two.", "Three four."]);
		expect(listener.highlight).toMatchObject({ block: 2 });
		expect(sleep.choice).toBe("off");
		expect(sleep.minutesLeft).toBeNull();
	});

	it("is the chapter the reader is in after a seek", async () => {
		const doc = chaptered("One two.", "Five six.");
		const { engine, speech, sleep } = await setup(doc);
		sleep.set("chapter");
		engine.seek({ block: 3, offset: 0 });
		engine.play();
		expect(speech.texts).toEqual(["Five six."]);
		expect(engine.playing).toBe(true);
		speech.end();
		// The last chapter ends with the text.
		expect(engine.playing).toBe(false);
		expect(sleep.choice).toBe("off");
	});

	it("starts its fade about 10 seconds before the chapter ends", async () => {
		const sentence = (n: number) => `a${n} b${n} c${n}.`;
		const doc = chaptered(
			Array.from({ length: 20 }, (_, n) => sentence(n)).join(" "),
			"Five six.",
		);
		const { engine, speech, sleep, fadeGain, pass } = await setup(doc);
		sleep.set("chapter");
		engine.play();
		let elapsed = 0;
		let fadedAt: number | undefined;
		// The voice says a word every half second, until the timer stops it.
		while (engine.playing && elapsed < 60_000) {
			const said = speech.current as NonNullable<typeof speech.current>;
			const words = [...said.text.matchAll(/\S+/g)];
			for (const word of words) {
				if (speech.current !== said) break;
				speech.boundary(word.index);
				pass(500);
				elapsed += 500;
				if (fadedAt === undefined && fadeGain().scheduled.length > 0) {
					fadedAt = elapsed;
				}
			}
			if (speech.current === said) speech.end();
		}
		expect(engine.position).toEqual({ block: 2, offset: 0 });
		expect(fadedAt).toBeDefined();
		const warning = (elapsed - (fadedAt as number)) / 1000;
		expect(warning).toBeGreaterThan(6);
		expect(warning).toBeLessThan(14);
	});

	it("brings the voice back if the reader pauses in the fade", async () => {
		const doc = chaptered("One two.", "Five six.");
		const { engine, speech, sleep, fadeGain, pass } = await setup(doc);
		sleep.set("chapter");
		engine.play();
		speech.end();
		pass(500);
		expect(fadeGain().settled).toBe(0);
		engine.pause();
		expect(fadeGain().settled).toBe(1);
		expect(sleep.choice).toBe("chapter");
	});
});

describe("the voice's fade", () => {
	it("sits between the voice and the voice bus", async () => {
		const { audio, context, fade } = await setup(TEXT);
		const speaker = createKokoroSpeaker({
			render: async () => ({
				samples: new Float32Array(48_000),
				sampleRate: 48_000,
				words: [{ offset: 0, start: 0, end: 1 }],
				ms: 1,
				cached: true,
			}),
			audio: fade.audio,
			clock: { now: () => 0, onTick: () => () => {} },
		});
		speaker.speak(
			{ text: "One.", rate: 1 },
			{ start() {}, boundary() {}, end() {}, error() {} },
		);
		await vi.waitFor(() => expect(context.sources).toHaveLength(1));
		const source = context.sources[0] as FakeSource;
		const into = source.connections[0] as FakeGain;
		const voiceBus = audio.buses?.voice as unknown as FakeNode;
		expect(into).not.toBe(voiceBus);
		expect(into.connections).toEqual([voiceBus]);
		fade.fadeOut(10);
		expect(into.gain.settled).toBe(0);
	});

	it("leaves the voice volume alone", async () => {
		const { audio, fade } = await setup(TEXT);
		const bus = gainInto(audio);
		const before = [...bus.events];
		fade.fadeOut(10);
		fade.restore();
		expect(bus.events).toEqual(before);
	});

	it("does nothing before there is any audio", () => {
		const audio = createAudioSystem({
			createContext: fakeContexts().create,
			storage: memoryStorage(),
		});
		const fade = createVoiceFade(audio);
		expect(() => {
			fade.fadeOut(10);
			fade.restore();
		}).not.toThrow();
		expect(audio.context).toBeUndefined();
	});
});
