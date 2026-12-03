import { afterEach, describe, expect, it, vi } from "vitest";
import { RECORDED_BEDS, RECORDINGS } from "../src/lib/audio/beds.ts";
import {
	AUDIO_PREFS_KEY,
	DEFAULT_AUDIO_PREFS,
} from "../src/lib/audio/prefs.ts";
import {
	type AudioSystem,
	CROSSFADE_S,
	createAudioSystem,
	DUCK_HOLD_S,
	DUCK_LEVEL,
	gainFor,
	PREVIEW_BED_S,
} from "../src/lib/audio/system.ts";
import {
	FakeBuffer,
	type FakeContext,
	type FakeGain,
	type FakeNode,
	type FakeSource,
	fakeContexts,
	memoryStorage,
} from "./fake-audio.ts";

function setup(
	options: {
		storage?: ReturnType<typeof memoryStorage>;
		/** Whether the page has had a user gesture yet. */
		active?: boolean;
		/** The browser holds every new context back until a gesture. */
		blocked?: boolean;
		fetchRecording?: (url: string) => Promise<ArrayBuffer>;
	} = {},
) {
	const contexts = fakeContexts(options.blocked);
	const storage = options.storage ?? memoryStorage();
	const system = createAudioSystem({
		createContext: contexts.create,
		storage,
		hasUserActivation: () => options.active ?? true,
		fetchRecording: options.fetchRecording,
	});
	return { system, contexts, storage };
}

const gainOf = (node: unknown) => (node as FakeGain).gain;

/** The bus a voice would play into, as the context sees it. */
function buses(system: AudioSystem) {
	const found = system.buses;
	if (!found) throw new Error("the system has no context yet");
	return found as unknown as Record<"voice" | "ambient" | "cue", FakeNode>;
}

/** Whether a gain this source plays through ramps down to nothing by `time`. */
function fadesToSilence(source: FakeSource, time: number): boolean {
	for (let node = source.connections[0]; node; node = node.connections[0]) {
		const last = "gain" in node ? gainOf(node).scheduled.at(-1) : undefined;
		if (last?.type === "ramp" && last.value === 0 && last.time === time)
			return true;
	}
	return false;
}

/** The nodes a noise source runs through: its fade, the duck, and the ambient bus. */
function chain(context: FakeContext) {
	const source = context.sources[context.sources.length - 1];
	if (!source) throw new Error("no noise source");
	const fade = source.connections[0] as FakeGain;
	const duck = fade.connections[0] as FakeGain;
	const bus = duck.connections[0] as FakeGain;
	return { source, fade, duck, bus };
}

describe("gainFor", () => {
	it("turns a volume into a perceptual gain: silent at 0, full at 1, quieter than linear between", () => {
		expect(gainFor(0)).toBe(0);
		expect(gainFor(1)).toBe(1);
		expect(gainFor(0.5)).toBe(0.25);
	});
});

describe("AudioSystem: one context, started by a gesture", () => {
	it("makes no context until it is unlocked", () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		system.tick();
		system.setVoiceActive(true);
		expect(contexts.made).toHaveLength(0);
		expect(system.context).toBeUndefined();
		expect(system.state).toBe("locked");
	});

	it("unlocking makes the one context and resumes it", async () => {
		const { system, contexts } = setup();
		expect(await system.unlock()).toBe(true);
		expect(contexts.made).toHaveLength(1);
		expect(contexts.last.resumes).toBe(1);
		expect(system.context).toBe(contexts.last);
		expect(system.state).toBe("running");
	});

	it("keeps one context however often, and however at once, it is unlocked", async () => {
		const { system, contexts } = setup();
		await Promise.all([system.unlock(), system.unlock(), system.unlock()]);
		await system.unlock();
		expect(contexts.made).toHaveLength(1);
		expect(contexts.last.listenerCount).toBe(1);
	});

	it("makes the context before the first await, so it starts inside the gesture", () => {
		const { system, contexts } = setup();
		void system.unlock();
		expect(contexts.made).toHaveLength(1);
	});

	it("reports a browser that holds the context back, and starts it on the next try", async () => {
		const { system, contexts } = setup({ blocked: true });
		expect(await system.unlock()).toBe(false);
		expect(system.state).toBe("suspended");
		const [context] = contexts.made;
		if (context) context.blocked = false;
		expect(await system.unlock()).toBe(true);
		expect(contexts.made).toHaveLength(1);
		expect(system.state).toBe("running");
	});

	it("tells subscribers when the state changes, including a change the browser makes", async () => {
		const { system, contexts } = setup();
		const seen: string[] = [];
		system.subscribe(() => seen.push(system.state));
		await system.unlock();
		contexts.last.setState("interrupted");
		expect(seen).toContain("running");
		expect(seen[seen.length - 1]).toBe("suspended");
	});

	it("makes a new context when the browser closed the old one", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		const first = contexts.last;
		first.setState("closed");
		expect(system.state).toBe("locked");
		await system.unlock();
		expect(contexts.made).toHaveLength(2);
		expect(system.context).toBe(contexts.last);
		expect(system.context).not.toBe(first);
	});

	it("closes its context and lets go of it when disposed", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		const context = contexts.last;
		system.dispose();
		expect(context.closes).toBe(1);
		expect(context.listenerCount).toBe(0);
		expect(await system.unlock()).toBe(false);
		expect(contexts.made).toHaveLength(1);
	});
});

describe("AudioSystem: the gesture and wake listeners", () => {
	it("unlocks on a gesture only once sound is wanted", async () => {
		const { system, contexts } = setup();
		system.setTick(false);
		const page = new EventTarget();
		system.arm(page);
		page.dispatchEvent(new Event("click"));
		expect(contexts.made).toHaveLength(0);
		system.setBed("white", true);
		page.dispatchEvent(new Event("click"));
		expect(contexts.made).toHaveLength(1);
		await system.unlock();
		expect(system.state).toBe("running");
	});

	it("takes a key press, a touch and a pointer release as gestures", () => {
		for (const type of ["keydown", "touchend", "pointerup"]) {
			const { system, contexts } = setup();
			const page = new EventTarget();
			system.arm(page);
			page.dispatchEvent(new Event(type));
			expect(contexts.made, type).toHaveLength(1);
		}
	});

	it("resumes a suspended context when the page comes back (focus, pageshow, visibility)", async () => {
		for (const type of ["focus", "pageshow", "visibilitychange"]) {
			const { system, contexts } = setup();
			system.setBed("pink", true);
			await system.unlock();
			const page = new EventTarget();
			system.arm(page);
			contexts.last.setState("interrupted");
			const before = contexts.last.resumes;
			page.dispatchEvent(new Event(type));
			expect(contexts.last.resumes, type).toBe(before + 1);
		}
	});

	it("does not make a context when the page wakes and none exists", () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		const page = new EventTarget();
		system.arm(page);
		page.dispatchEvent(new Event("focus"));
		expect(contexts.made).toHaveLength(0);
	});

	it("stops listening once disarmed", () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		const page = new EventTarget();
		const disarm = system.arm(page);
		disarm();
		page.dispatchEvent(new Event("click"));
		expect(contexts.made).toHaveLength(0);
	});

	it("does not start the context for a page that has had no gesture, but starts it on the first", () => {
		const { system, contexts } = setup({ active: false });
		system.setBed("pink", true);
		system.setReading(true);
		expect(contexts.made).toHaveLength(0);
		const page = new EventTarget();
		system.arm(page);
		page.dispatchEvent(new Event("click"));
		expect(contexts.made).toHaveLength(1);
	});
});

describe("AudioSystem: three buses with their own volumes", () => {
	it("routes the voice, ambient and cue buses to the output through one master", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		const { voice, ambient, cue } = buses(system);
		for (const bus of [voice, ambient, cue]) {
			expect(bus.reaches(contexts.last.destination)).toBe(true);
		}
		expect(new Set([voice, ambient, cue]).size).toBe(3);
	});

	it("sets each bus's volume on its own", async () => {
		const { system } = setup();
		await system.unlock();
		const { voice, ambient, cue } = buses(system);
		system.setVolume("voice", 0.5);
		expect(gainOf(voice).settled).toBe(gainFor(0.5));
		expect(gainOf(ambient).settled).toBe(
			gainFor(DEFAULT_AUDIO_PREFS.volumes.ambient),
		);
		expect(gainOf(cue).settled).toBe(gainFor(DEFAULT_AUDIO_PREFS.volumes.cue));
		system.setVolume("cue", 0);
		expect(gainOf(cue).settled).toBe(0);
		expect(gainOf(voice).settled).toBe(gainFor(0.5));
	});

	it("ramps a volume change instead of jumping, so it makes no click", async () => {
		const { system } = setup();
		await system.unlock();
		system.setVolume("voice", 0.2);
		const last = gainOf(buses(system).voice).scheduled.at(-1);
		expect(last?.type).toBe("target");
	});

	it("applies volumes chosen before the context existed", async () => {
		const { system } = setup();
		system.setVolume("ambient", 0.8);
		await system.unlock();
		expect(gainOf(buses(system).ambient).settled).toBe(gainFor(0.8));
	});

	it("keeps a volume in range", () => {
		const { system } = setup();
		system.setVolume("voice", 7);
		expect(system.prefs.volumes.voice).toBe(1);
		system.setVolume("voice", -2);
		expect(system.prefs.volumes.voice).toBe(0);
		system.setVolume("voice", Number.NaN);
		expect(system.prefs.volumes.voice).toBe(DEFAULT_AUDIO_PREFS.volumes.voice);
	});
});

describe("AudioSystem: Ambient Beds", () => {
	it("plays a bed that is on while reading, looped, from a buffer it generated", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setBed("pink", true);
		expect(contexts.last.sources).toHaveLength(0);
		system.setReading(true);
		const { source, fade, bus } = chain(contexts.last);
		expect(source.loop).toBe(true);
		expect(source.startedAt).toBeDefined();
		expect(source.buffer?.data.some((sample) => sample !== 0)).toBe(true);
		expect(gainOf(fade).settled).toBe(1);
		expect(bus).toBe(buses(system).ambient);
	});

	it("plays nothing with every bed off, and nothing when the reader is not reading", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setReading(true);
		expect(contexts.last.sources).toHaveLength(0);
		system.setBed("brown", true);
		expect(contexts.last.sources).toHaveLength(1);
		system.setReading(false);
		const { source, fade } = chain(contexts.last);
		expect(gainOf(fade).settled).toBe(0);
		expect(source.stoppedAt).toBeGreaterThan(contexts.last.currentTime);
	});

	it("layers beds, each with its own fade into the same duck", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setReading(true);
		system.setBed("brown", true);
		system.setBed("white", true);
		expect(system.prefs.beds).toEqual(["white", "brown"]);
		const [brown, white] = contexts.last.sources;
		expect(contexts.last.sources).toHaveLength(2);
		const fades = [brown, white].map(
			(source) => source?.connections[0] as FakeGain,
		);
		expect(fades[0]).not.toBe(fades[1]);
		expect(fades[0]?.connections[0]).toBe(fades[1]?.connections[0]);
		for (const source of [brown, white]) {
			expect(source?.reaches(buses(system).ambient)).toBe(true);
			expect(source?.stoppedAt).toBeUndefined();
		}
	});

	it("switches one bed off and leaves the others playing as they were", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setReading(true);
		system.setBed("white", true);
		system.setBed("brown", true);
		system.setBed("white", false);
		const [white, brown] = contexts.last.sources;
		expect(contexts.last.sources).toHaveLength(2);
		expect(gainOf(white?.connections[0]).settled).toBe(0);
		expect(white?.stoppedAt).toBeGreaterThan(contexts.last.currentTime);
		expect(gainOf(brown?.connections[0]).settled).toBe(1);
		expect(brown?.stoppedAt).toBeUndefined();
	});

	it("generates each kind of noise once and reuses it", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setBed("pink", true);
		system.setReading(true);
		system.setReading(false);
		system.setReading(true);
		system.setBed("white", true);
		system.setBed("pink", false);
		system.setBed("pink", true);
		expect(contexts.last.buffers).toHaveLength(2);
		expect(contexts.last.sources[0]?.buffer).toBe(
			contexts.last.sources[3]?.buffer,
		);
	});

	it("does not start the same bed twice", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setBed("pink", true);
		system.setReading(true);
		system.setReading(true);
		system.setBed("pink", true);
		expect(contexts.last.sources).toHaveLength(1);
	});

	it("starts the beds reading asked for when the context unlocks, inside the same gesture", () => {
		const { system, contexts } = setup();
		system.setBed("brown", true);
		system.setBed("white", true);
		system.setReading(true);
		expect(contexts.made).toHaveLength(1);
		expect(contexts.last.sources).toHaveLength(2);
	});

	it("starts the beds again on a new context after the old one was closed", async () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		system.setReading(true);
		await system.unlock();
		contexts.last.setState("closed");
		await system.unlock();
		expect(contexts.made).toHaveLength(2);
		expect(contexts.last.sources).toHaveLength(1);
	});

	it("stops its beds and leaves nothing playing when disposed", async () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		system.setBed("rain", true);
		system.setReading(true);
		await system.unlock();
		system.dispose();
		expect(contexts.last.sources.length).toBeGreaterThan(1);
		const stopped = contexts.last.sources.every(
			(source) => source.stoppedAt !== undefined,
		);
		expect(stopped).toBe(true);
	});
});

/** A fetcher a test answers by hand: nothing arrives until it says so. */
function fakeFetcher() {
	const asked: string[] = [];
	const waiting: {
		resolve: (bytes: ArrayBuffer) => void;
		reject: (error: Error) => void;
	}[] = [];
	return {
		asked,
		fetch: (url: string) => {
			asked.push(url);
			return new Promise<ArrayBuffer>((resolve, reject) => {
				waiting.push({ resolve, reject });
			});
		},
		async arrive() {
			for (const each of waiting.splice(0)) each.resolve(new ArrayBuffer(8));
			await settle();
		},
		async fail(error = new TypeError("Failed to fetch")) {
			for (const each of waiting.splice(0)) each.reject(error);
			await settle();
		},
	};
}

/** Lets the promise chain from a fetch to a decoded buffer run, fake timers or not. */
async function settle() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** An unlocked, reading system, and the buffers its context decodes. */
async function recorded(options: Parameters<typeof setup>[0] = {}) {
	const fetcher = fakeFetcher();
	const rig = setup({ ...options, fetchRecording: fetcher.fetch });
	await rig.system.unlock();
	const context = rig.contexts.last;
	const decoded: FakeBuffer[] = [];
	context.decodeAudio = () => {
		const buffer = new FakeBuffer(2, 48_000, 48_000);
		decoded.push(buffer);
		return buffer;
	};
	const recordings = () =>
		context.sources.filter(
			(source) => source.buffer && decoded.includes(source.buffer),
		);
	const standIns = () =>
		context.sources.filter(
			(source) => !(source.buffer && decoded.includes(source.buffer)),
		);
	return { ...rig, fetcher, context, decoded, recordings, standIns };
}

describe("AudioSystem: recorded beds", () => {
	for (const bed of RECORDED_BEDS) {
		it(`plays ${bed}'s synthesized stand-in at once, into the ambient bus`, async () => {
			const rig = await recorded();
			rig.system.setReading(true);
			rig.system.setBed(bed, true);
			expect(rig.standIns().length).toBeGreaterThan(0);
			for (const source of rig.standIns()) {
				expect(source.loop).toBe(true);
				expect(source.startedAt).toBeDefined();
				expect(source.reaches(buses(rig.system).ambient)).toBe(true);
				expect(source.buffer?.data.some((sample) => sample !== 0)).toBe(true);
			}
			expect(rig.fetcher.asked).toEqual([RECORDINGS[bed].url]);
			expect(rig.recordings()).toHaveLength(0);
		});
	}

	it("crossfades from the stand-in to the recording when the fetch resolves", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("rain", true);
		const standIns = rig.standIns();
		rig.context.currentTime = 5;
		await rig.fetcher.arrive();

		const [recording] = rig.recordings();
		expect(rig.recordings()).toHaveLength(1);
		const { loopStart, loopSeconds } = RECORDINGS.rain;
		expect(recording?.loop).toBe(true);
		expect(recording?.loopStart).toBe(loopStart);
		expect(recording?.loopEnd).toBeCloseTo(loopStart + loopSeconds, 6);
		expect(recording?.startOffset).toBe(loopStart);
		expect(recording?.reaches(buses(rig.system).ambient)).toBe(true);

		const incoming = gainOf(recording?.connections[0]);
		expect(incoming.scheduled[0]).toMatchObject({ value: 0, time: 5 });
		expect(incoming.scheduled.at(-1)).toMatchObject({
			type: "ramp",
			value: 1,
			time: 5 + CROSSFADE_S,
		});
		// The stand-in's level goes down over the same stretch, and then it stops.
		for (const source of standIns) {
			expect(fadesToSilence(source, 5 + CROSSFADE_S)).toBe(true);
			expect(source.stoppedAt).toBeGreaterThanOrEqual(5 + CROSSFADE_S);
		}
		expect(recording?.stoppedAt).toBeUndefined();
	});

	for (const [why, fail] of [
		["the device is offline", new TypeError("Failed to fetch")],
		["the server refuses", new Error("404")],
	] as const) {
		it(`keeps the stand-in playing when ${why}`, async () => {
			const rig = await recorded();
			rig.system.setReading(true);
			rig.system.setBed("cafe", true);
			const playing = rig.standIns();
			await rig.fetcher.fail(fail);
			expect(rig.context.sources).toHaveLength(playing.length);
			for (const source of playing) expect(source.stoppedAt).toBeUndefined();
		});
	}

	it("keeps the stand-in playing when the file cannot be decoded", async () => {
		const rig = await recorded();
		rig.context.decodeAudio = () => Promise.reject(new Error("not audio"));
		rig.system.setReading(true);
		rig.system.setBed("fire", true);
		const playing = [...rig.context.sources];
		await rig.fetcher.arrive();
		expect(rig.context.sources).toHaveLength(playing.length);
		for (const source of playing) expect(source.stoppedAt).toBeUndefined();
	});

	it("asks for the recording again the next time the bed starts after a failure", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("rain", true);
		await rig.fetcher.fail();
		rig.system.setReading(false);
		rig.system.setReading(true);
		expect(rig.fetcher.asked).toHaveLength(2);
		await rig.fetcher.arrive();
		expect(rig.recordings()).toHaveLength(1);
	});

	it("fetches nothing until a recorded bed is turned on", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("white", true);
		rig.system.setBed("brown", true);
		expect(rig.fetcher.asked).toEqual([]);
		rig.system.setBed("cafe", true);
		expect(rig.fetcher.asked).toEqual([RECORDINGS.cafe.url]);
	});

	it("fetches a bed turned on while paused, so it is there to keep", async () => {
		const rig = await recorded();
		rig.system.setBed("fire", true);
		expect(rig.fetcher.asked).toEqual([RECORDINGS.fire.url]);
		expect(rig.context.sources).toHaveLength(0);
	});

	it("fetches the recordings a preset turns on", async () => {
		const rig = await recorded();
		rig.system.setPrefs({ ...rig.system.prefs, beds: ["pink", "rain"] });
		expect(rig.fetcher.asked).toEqual([RECORDINGS.rain.url]);
	});

	it("fetches nothing for beds saved on until the reader reads", async () => {
		const storage = memoryStorage({
			[AUDIO_PREFS_KEY]: JSON.stringify({ beds: ["rain"] }),
		});
		const rig = await recorded({ storage });
		expect(rig.fetcher.asked).toEqual([]);
		rig.system.setReading(true);
		expect(rig.fetcher.asked).toEqual([RECORDINGS.rain.url]);
	});

	it("fetches once, and starts a recording it has straight away", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("rain", true);
		await rig.fetcher.arrive();
		rig.system.setReading(false);
		const before = rig.context.sources.length;
		rig.system.setReading(true);
		expect(rig.context.sources).toHaveLength(before + 1);
		expect(rig.recordings()).toHaveLength(2);
		expect(rig.fetcher.asked).toHaveLength(1);
	});

	it("starts no recording for a bed switched off before it arrived", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("rain", true);
		rig.system.setBed("rain", false);
		await rig.fetcher.arrive();
		expect(rig.recordings()).toHaveLength(0);
		for (const source of rig.context.sources) {
			expect(source.stoppedAt).toBeDefined();
		}
	});

	it("stops the recording with its bed", async () => {
		const rig = await recorded();
		rig.system.setReading(true);
		rig.system.setBed("rain", true);
		await rig.fetcher.arrive();
		rig.system.setReading(false);
		expect(rig.recordings()[0]?.stoppedAt).toBeGreaterThan(
			rig.context.currentTime,
		);
	});
});

describe("AudioSystem: bed previews", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("plays a bed that is off while the reader is not reading, then stops by itself", async () => {
		vi.useFakeTimers();
		const { system, contexts } = setup();
		system.previewBed("brown");
		expect(contexts.made).toHaveLength(1);
		const { source, bus } = chain(contexts.last);
		expect(bus).toBe(buses(system).ambient);
		expect(system.prefs.beds).toEqual([]);
		vi.advanceTimersByTime(PREVIEW_BED_S * 1000 - 1);
		expect(source.stoppedAt).toBeUndefined();
		vi.advanceTimersByTime(1);
		expect(source.stoppedAt).toBeDefined();
	});

	it("previews one bed at a time", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.previewBed("white");
		system.previewBed("pink");
		const [white, pink] = contexts.last.sources;
		expect(white?.stoppedAt).toBeDefined();
		expect(pink?.stoppedAt).toBeUndefined();
		system.stopPreview();
		expect(pink?.stoppedAt).toBeDefined();
	});

	it("leaves a bed that is already playing alone, during and after", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setBed("pink", true);
		system.setReading(true);
		system.previewBed("pink");
		system.stopPreview();
		expect(contexts.last.sources).toHaveLength(1);
		expect(contexts.last.sources[0]?.stoppedAt).toBeUndefined();
	});

	it("ends when reading starts, so only the beds that are on play", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.previewBed("white");
		system.setReading(true);
		expect(contexts.last.sources[0]?.stoppedAt).toBeDefined();
	});

	it("is silent while muted", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setMuted(true);
		system.previewBed("white");
		expect(contexts.last.sources).toHaveLength(0);
	});

	it("fetches a recorded bed, and gives the recording a full preview once it arrives", async () => {
		const rig = await recorded();
		vi.useFakeTimers();
		rig.system.previewBed("rain");
		expect(rig.fetcher.asked).toEqual([RECORDINGS.rain.url]);
		vi.advanceTimersByTime((PREVIEW_BED_S - 1) * 1000);
		await rig.fetcher.arrive();
		const [recording] = rig.recordings();
		expect(recording).toBeDefined();
		vi.advanceTimersByTime(PREVIEW_BED_S * 1000 - 1);
		expect(recording?.stoppedAt).toBeUndefined();
		vi.advanceTimersByTime(1);
		expect(recording?.stoppedAt).toBeDefined();
	});
});

describe("AudioSystem: ducking", () => {
	async function playing() {
		const rig = setup();
		await rig.system.unlock();
		rig.system.setBed("pink", true);
		rig.system.setReading(true);
		return { ...rig, ...chain(rig.contexts.last) };
	}

	it("starts at full level with no voice", async () => {
		const { duck } = await playing();
		expect(duck.gain.settled).toBe(1);
	});

	it("drops the ambient bus under the voice, smoothly and at once", async () => {
		const { system, duck, contexts } = await playing();
		system.setVoiceActive(true);
		expect(duck.gain.settled).toBe(DUCK_LEVEL);
		expect(DUCK_LEVEL).toBeLessThan(0.5);
		const last = duck.gain.scheduled.at(-1);
		expect(last?.type).toBe("target");
		expect(last?.time).toBe(contexts.last.currentTime);
	});

	it("brings it back after a hold, so the gap between sentences does not pump", async () => {
		const { system, duck, contexts } = await playing();
		contexts.last.currentTime = 10;
		system.setVoiceActive(true);
		system.setVoiceActive(false);
		const last = duck.gain.scheduled.at(-1);
		expect(last?.value).toBe(1);
		expect(last?.time).toBe(10 + DUCK_HOLD_S);
	});

	it("keeps ducking when the voice returns within the hold", async () => {
		const { system, duck } = await playing();
		system.setVoiceActive(true);
		system.setVoiceActive(false);
		system.setVoiceActive(true);
		expect(
			duck.gain.scheduled.some(
				(event) => event.value === 1 && event.type === "target",
			),
		).toBe(false);
		expect(duck.gain.settled).toBe(DUCK_LEVEL);
	});

	it("is on whichever noise plays, and whatever the ambient volume", async () => {
		const { system, contexts } = await playing();
		system.setVoiceActive(true);
		system.setBed("white", true);
		system.setVolume("ambient", 1);
		expect(chain(contexts.last).duck.gain.settled).toBe(DUCK_LEVEL);
	});

	it("starts ducked when the voice was already speaking as the context unlocked", () => {
		const { system, contexts } = setup();
		system.setBed("pink", true);
		system.setReading(true);
		system.setVoiceActive(true);
		expect(chain(contexts.last).duck.gain.settled).toBe(DUCK_LEVEL);
	});
});

describe("AudioSystem: the per-word tick", () => {
	it("plays a short blip into the cue bus", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		contexts.last.currentTime = 4;
		system.tick();
		const [oscillator] = contexts.last.oscillators;
		expect(oscillator).toBeDefined();
		expect(oscillator?.startedAt).toBeGreaterThanOrEqual(4);
		expect(
			(oscillator?.stoppedAt ?? 0) - (oscillator?.startedAt ?? 0),
		).toBeLessThan(0.05);
		const envelope = oscillator?.connections[0] as FakeGain;
		expect(
			envelope.reaches(buses(system).cue) ||
				envelope.connections.includes(buses(system).cue),
		).toBe(true);
	});

	it("is silent when the context has not started or is suspended", async () => {
		const { system, contexts } = setup();
		system.tick();
		await system.unlock();
		contexts.last.setState("interrupted");
		system.tick();
		expect(contexts.last.oscillators).toHaveLength(0);
	});

	it("sounds at the pitch the reader chose", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.tick();
		system.setTickPitch(1.5);
		system.tick();
		const [first, second] = contexts.last.oscillators;
		expect(first?.frequency.events.at(-1)?.value).toBe(880);
		expect(second?.frequency.events.at(-1)?.value).toBe(1320);
		expect(system.prefs.tickPitch).toBe(1.5);
	});

	it("is quiet when the cue volume is zero", async () => {
		const { system, contexts } = setup();
		await system.unlock();
		system.setVolume("cue", 0);
		system.tick();
		expect(contexts.last.oscillators).toHaveLength(0);
	});
});

describe("AudioSystem: device-only settings", () => {
	it("keeps the volumes, the beds and the tick on this device", () => {
		const { system, storage } = setup();
		system.setVolume("voice", 0.4);
		system.setVolume("ambient", 0.6);
		system.setBed("brown", true);
		system.setTick(true);
		const raw = storage.data.get(AUDIO_PREFS_KEY);
		expect(JSON.parse(raw ?? "{}")).toEqual({
			volumes: {
				voice: 0.4,
				ambient: 0.6,
				cue: DEFAULT_AUDIO_PREFS.volumes.cue,
			},
			beds: ["brown"],
			tick: true,
			tickPitch: 1,
			interfaceSounds: true,
			soundSet: "speeedy",
			muted: false,
			unlockChime: "fifth",
			sweepTick: false,
			chimeOnUnlock: true,
		});
		const again = setup({ storage });
		expect(again.system.prefs).toEqual({
			volumes: {
				voice: 0.4,
				ambient: 0.6,
				cue: DEFAULT_AUDIO_PREFS.volumes.cue,
			},
			beds: ["brown"],
			tick: true,
			tickPitch: 1,
			interfaceSounds: true,
			soundSet: "speeedy",
			muted: false,
			unlockChime: "fifth",
			sweepTick: false,
			chimeOnUnlock: true,
		});
	});

	it("takes a whole set at once, as a preset applies it", () => {
		const { system, storage } = setup();
		const set = {
			volumes: { voice: 0.5, ambient: 0.4, cue: 0.8 },
			beds: ["pink" as const],
			tick: true,
			tickPitch: 2,
			interfaceSounds: false,
			soundSet: "glass" as const,
			muted: false,
			unlockChime: "three" as const,
			sweepTick: true,
			chimeOnUnlock: false,
		};
		system.setPrefs(set);
		expect(system.prefs).toEqual(set);
		expect(JSON.parse(storage.data.get(AUDIO_PREFS_KEY) ?? "{}")).toEqual(set);
	});

	it("tells subscribers when a setting changes", () => {
		const { system } = setup();
		let calls = 0;
		const stop = system.subscribe(() => calls++);
		system.setBed("white", true);
		expect(calls).toBeGreaterThan(0);
		stop();
		const before = calls;
		system.setTick(true);
		expect(calls).toBe(before);
	});
});
