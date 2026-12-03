import {
	buildTimeline,
	createEngine,
	createManualClock,
} from "@speeedy/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUDIO_PREFS_KEY } from "../src/lib/audio/prefs.ts";
import { attachReadingSound } from "../src/lib/audio/reading-sound.ts";
import {
	CHIME_IDS,
	punctuationOf,
	SOUND_SET_IDS,
	type SoundSetId,
} from "../src/lib/audio/sets.ts";
import {
	type AudioSystem,
	createAudioSystem,
	gainFor,
} from "../src/lib/audio/system.ts";
import {
	type FakeContext,
	type FakeGain,
	type FakeNode,
	type FakeOscillator,
	fakeContexts,
	memoryStorage,
} from "./fake-audio.ts";

function setup(
	options: {
		storage?: ReturnType<typeof memoryStorage>;
		active?: boolean;
		blocked?: boolean;
	} = {},
) {
	const contexts = fakeContexts(options.blocked);
	const storage = options.storage ?? memoryStorage();
	const system = createAudioSystem({
		createContext: contexts.create,
		storage,
		hasUserActivation: () => options.active ?? true,
	});
	return { system, contexts, storage };
}

/** A system whose context is running, with a clock that has moved on. */
async function running() {
	const rig = setup();
	await rig.system.unlock();
	rig.contexts.last.currentTime = 4;
	return { ...rig, context: rig.contexts.last };
}

function busesOf(system: AudioSystem) {
	const found = system.buses;
	if (!found) throw new Error("the system has no context yet");
	return found as unknown as Record<"voice" | "ambient" | "cue", FakeGain>;
}

/** Let a context that was just asked to resume do it. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What one oscillator plays and how it is shaped, relative to the clock it was made at. */
function played(oscillator: FakeOscillator, from = 4) {
	const level = oscillator.connections[0] as FakeGain;
	const envelope = level.connections[0] as FakeGain;
	const [set, ...ramps] = oscillator.frequency.scheduled;
	const start = oscillator.startedAt ?? 0;
	const peak = envelope.gain.scheduled.find((event) => event.type === "ramp");
	const fall = envelope.gain.scheduled.find((event) => event.type === "exp");
	return {
		wave: oscillator.type,
		hz: Math.round(set?.value ?? 0),
		sweptTo: ramps[0] ? Math.round(ramps[0].value) : undefined,
		at: Number((start - from).toFixed(3)),
		lasts: Number(((oscillator.stoppedAt ?? 0) - start).toFixed(3)),
		peak: Number((peak?.value ?? 0).toFixed(4)),
		attack: Number(((peak?.time ?? 0) - start).toFixed(3)),
		falls: Number(((fall?.time ?? 0) - start).toFixed(3)),
		level: Number(level.gain.value.toFixed(2)),
		envelope,
	};
}

const notes = (context: FakeContext) =>
	context.oscillators.map((o) => played(o));

/** The recipes the Sound lab was tuned with, at twice its gain: the default cue is half as loud. */
const RECIPES: Record<
	SoundSetId,
	{
		wave: string;
		pitch: number;
		seconds: number;
		gain: number;
		sweep?: number;
		noise?: number;
		filter?: { type: string; of: (hz: number) => number; q: number };
		toggle: "two-note" | "knock";
	}
> = {
	speeedy: {
		wave: "sine",
		pitch: 1,
		seconds: 0.012,
		gain: 0.07,
		toggle: "two-note",
	},
	softpop: {
		wave: "sine",
		pitch: 0.7,
		seconds: 0.045,
		gain: 0.1,
		sweep: 0.45,
		toggle: "two-note",
	},
	woodblock: {
		wave: "triangle",
		pitch: 1.4,
		seconds: 0.03,
		gain: 0.1,
		sweep: 0.9,
		noise: 0.25,
		filter: { type: "bandpass", of: (hz) => hz * 2, q: 4 },
		toggle: "knock",
	},
	typewriter: {
		wave: "square",
		pitch: 2,
		seconds: 0.008,
		gain: 0.024,
		noise: 0.6,
		filter: { type: "highpass", of: () => 2500, q: 0.7 },
		toggle: "knock",
	},
	glass: {
		wave: "sine",
		pitch: 2.1,
		seconds: 0.12,
		gain: 0.05,
		toggle: "two-note",
	},
};

/** A blip of `set` at `hz`, checked against its recipe. */
function expectBlip(
	context: FakeContext,
	oscillator: FakeOscillator,
	set: SoundSetId,
	hz: number,
	cue: FakeNode,
) {
	const recipe = RECIPES[set];
	const note = played(oscillator);
	expect(note).toMatchObject({
		wave: recipe.wave,
		hz: Math.round(hz * recipe.pitch),
		sweptTo: recipe.sweep
			? Math.round(hz * recipe.pitch * recipe.sweep)
			: undefined,
		lasts: Number((recipe.seconds + 0.02).toFixed(3)),
		peak: recipe.gain,
		attack: 0.002,
		falls: Number((recipe.seconds + 0.01).toFixed(3)),
		level: Number((1 - (recipe.noise ?? 0)).toFixed(2)),
	});
	expect(note.envelope.connections).toContain(cue);
	if (!recipe.noise || !recipe.filter) {
		expect(context.sources).toHaveLength(0);
		return;
	}
	const [source] = context.sources;
	const [filter] = context.filters;
	expect(source?.buffer?.data.some((sample) => sample !== 0)).toBe(true);
	expect(filter?.type).toBe(recipe.filter.type);
	expect(filter?.frequency.value).toBeCloseTo(
		recipe.filter.of(hz * recipe.pitch),
	);
	expect(filter?.Q.value).toBe(recipe.filter.q);
	const noiseGain = filter?.connections[0] as FakeGain;
	expect(noiseGain.gain.value).toBeCloseTo(recipe.noise * 3);
	expect(noiseGain.connections).toContain(note.envelope);
	expect(source?.startedAt).toBe(oscillator.startedAt);
	expect(source?.stoppedAt).toBe(oscillator.stoppedAt);
}

describe("AudioSystem: Sound Sets", () => {
	it("offers Speeedy, Soft pop, Woodblock, Typewriter and Glass, with Speeedy the default", () => {
		expect([...SOUND_SET_IDS]).toEqual([
			"speeedy",
			"softpop",
			"woodblock",
			"typewriter",
			"glass",
		]);
		expect(setup().system.prefs.soundSet).toBe("speeedy");
	});

	for (const set of Object.keys(RECIPES) as SoundSetId[]) {
		it(`plays a button press with the ${set} recipe on the cue bus`, async () => {
			const { system, context } = await running();
			system.setSoundSet(set);
			system.press("button");
			expect(context.oscillators).toHaveLength(1);
			const [oscillator] = context.oscillators;
			if (!oscillator) throw new Error("no note");
			expectBlip(context, oscillator, set, 880, busesOf(system).cue);
		});

		it(`plays a link lower than a button in ${set}`, async () => {
			const { system, context } = await running();
			system.setSoundSet(set);
			system.press("link");
			const [oscillator] = context.oscillators;
			if (!oscillator) throw new Error("no note");
			expectBlip(context, oscillator, set, 660, busesOf(system).cue);
		});

		it(`plays a switch with the ${set} toggle`, async () => {
			const { system, context } = await running();
			system.setSoundSet(set);
			system.press("toggle");
			if (RECIPES[set].toggle === "knock") {
				const [oscillator] = context.oscillators;
				expect(context.oscillators).toHaveLength(1);
				if (!oscillator) throw new Error("no note");
				expectBlip(context, oscillator, set, 520, busesOf(system).cue);
				return;
			}
			expect(notes(context)).toMatchObject([
				{ wave: "sine", hz: 880, at: 0, lasts: 0.032, peak: 0.07 },
				{ wave: "sine", hz: 1100, at: 0.01, lasts: 0.032, peak: 0.07 },
			]);
		});

		it(`previews ${set} without choosing it: a word, a clause and a sentence end`, async () => {
			const { system, context } = await running();
			system.setInterfaceSounds(false);
			system.setTick(false);
			system.preview(set);
			const pitch = RECIPES[set].pitch;
			expect(notes(context).map((note) => note.hz)).toEqual(
				[880, 780, 660].map((hz) => Math.round(hz * pitch)),
			);
			const starts = notes(context).map((note) => note.at);
			expect(starts).toEqual([...starts].sort((a, b) => a - b));
			expect(new Set(starts).size).toBe(3);
			expect(system.prefs.soundSet).toBe("speeedy");
		});
	}

	it("keeps the chosen Sound Set on this device", () => {
		const { system, storage } = setup();
		system.setSoundSet("glass");
		expect(setup({ storage }).system.prefs.soundSet).toBe("glass");
	});

	it("refuses a Sound Set it does not have", () => {
		const { system } = setup();
		system.setSoundSet("kazoo" as SoundSetId);
		expect(system.prefs.soundSet).toBe("speeedy");
	});
});

describe("AudioSystem: the Word Tick's punctuation pitch", () => {
	it("hears the shape of the sentence from the word's trailing punctuation", () => {
		for (const word of ["end.", "why?", "wow!", 'said."', "(so.)", "wait…"]) {
			expect(punctuationOf(word), word).toBe("sentence");
		}
		for (const word of ["one,", "two;", "three:", '"four,"', "(five),"]) {
			expect(punctuationOf(word), word).toBe("clause");
		}
		for (const word of ["plain", "don't", "well-made", "(aside)", "e.g"]) {
			expect(punctuationOf(word), word).toBe("word");
		}
		expect(punctuationOf("two words, three.")).toBe("sentence");
	});

	for (const [punctuation, hz] of [
		["sentence", 660],
		["clause", 780],
		["word", 880],
	] as const) {
		it(`ticks at ${hz} Hz after a ${punctuation}, times the pitch setting`, async () => {
			const { system, context } = await running();
			system.tick(punctuation);
			system.setTickPitch(1.5);
			system.tick(punctuation);
			expect(notes(context).map((note) => note.hz)).toEqual([hz, hz * 1.5]);
		});

		it(`ticks a ${punctuation} in the active Set's timbre`, async () => {
			const { system, context } = await running();
			system.setSoundSet("glass");
			system.tick(punctuation);
			const [oscillator] = context.oscillators;
			if (!oscillator) throw new Error("no note");
			expectBlip(context, oscillator, "glass", hz, busesOf(system).cue);
		});
	}

	it("gets each Frame's own class from the reading, in a silent mode", async () => {
		const { system, context } = await running();
		const clock = createManualClock();
		const engine = createEngine({
			clock,
			timeline: buildTimeline(
				{
					version: 1,
					blocks: [{ kind: "paragraph", text: "one, two. three", spans: [] }],
				},
				{ wpm: 300 },
			),
		});
		const detach = attachReadingSound({
			engine,
			audio: system,
			silent: () => true,
			page: new EventTarget(),
		});
		engine.play();
		// The clock moves in the small steps a real one would, so no Frame is skipped.
		for (let i = 0; i < 20; i++) clock.advance(100);
		detach();
		expect(notes(context).map((note) => note.hz)).toEqual([780, 660, 880]);
	});
});

describe("AudioSystem: Interface Sounds and the Word Tick are separate", () => {
	it("both start on", () => {
		const { prefs } = setup().system;
		expect(prefs.interfaceSounds).toBe(true);
		expect(prefs.tick).toBe(true);
		expect(prefs.volumes).toMatchObject({ cue: 0.5, ambient: 0.3 });
	});

	it("ticks with Interface Sounds off", async () => {
		const { system, context } = await running();
		system.setInterfaceSounds(false);
		system.press("button");
		system.press("toggle");
		expect(context.oscillators).toHaveLength(0);
		system.tick("word");
		expect(context.oscillators).toHaveLength(1);
	});

	it("plays Interface Sounds with the Word Tick off", async () => {
		const { system, context } = await running();
		system.setTick(false);
		system.tick("word");
		expect(context.oscillators).toHaveLength(0);
		system.press("button");
		expect(context.oscillators).toHaveLength(1);
	});

	it("keeps both switches on this device", () => {
		const { system, storage } = setup();
		system.setInterfaceSounds(false);
		system.setTick(false);
		const again = setup({ storage }).system.prefs;
		expect(again.interfaceSounds).toBe(false);
		expect(again.tick).toBe(false);
	});
});

describe("AudioSystem: a first press is enough", () => {
	it("makes the context inside the press and plays once it runs", async () => {
		const { system, contexts } = setup();
		system.press("button");
		expect(contexts.made).toHaveLength(1);
		await settled();
		expect(contexts.last.oscillators).toHaveLength(1);
	});

	it("makes no context for a press that makes no sound", async () => {
		const off = setup();
		off.system.setInterfaceSounds(false);
		off.system.press("button");
		const muted = setup();
		muted.system.setMuted(true);
		muted.system.press("button");
		const quiet = setup();
		quiet.system.setVolume("cue", 0);
		quiet.system.press("button");
		await settled();
		for (const rig of [off, muted, quiet]) {
			expect(rig.contexts.made).toHaveLength(0);
		}
	});

	it("makes the context for a reader who starts reading, with nothing to set up", () => {
		const { system, contexts } = setup();
		system.setReading(true);
		expect(contexts.made).toHaveLength(1);
	});

	it("makes none for a reader who muted, or turned the tick off", () => {
		const muted = setup();
		muted.system.setMuted(true);
		muted.system.setReading(true);
		const off = setup();
		off.system.setTick(false);
		off.system.setReading(true);
		expect(muted.contexts.made).toHaveLength(0);
		expect(off.contexts.made).toHaveLength(0);
	});
});

describe("AudioSystem: mute", () => {
	it("silences the cue and ambient buses and leaves the voice bus playing", async () => {
		const { system } = await running();
		system.setMuted(true);
		const buses = busesOf(system);
		expect(buses.cue.gain.settled).toBe(0);
		expect(buses.ambient.gain.settled).toBe(0);
		expect(buses.voice.gain.settled).toBe(gainFor(1));
		system.setMuted(false);
		expect(buses.cue.gain.settled).toBe(gainFor(0.5));
		expect(buses.ambient.gain.settled).toBe(gainFor(0.3));
	});

	it("schedules no cue while muted", async () => {
		const { system, context } = await running();
		system.setMuted(true);
		system.press("button");
		system.tick("word");
		system.chime("break");
		system.preview("glass");
		expect(context.oscillators).toHaveLength(0);
	});

	it("keeps a volume turned while muted, without letting it sound", async () => {
		const { system } = await running();
		system.setMuted(true);
		system.setVolume("cue", 0.8);
		system.setVolume("voice", 0.5);
		const buses = busesOf(system);
		expect(buses.cue.gain.settled).toBe(0);
		expect(buses.voice.gain.settled).toBe(gainFor(0.5));
		system.setMuted(false);
		expect(buses.cue.gain.settled).toBe(gainFor(0.8));
	});

	it("applies a mute chosen before the context existed, and keeps it on this device", async () => {
		const { system, storage } = setup();
		system.setMuted(true);
		const again = setup({ storage });
		expect(again.system.prefs.muted).toBe(true);
		await again.system.unlock();
		expect(busesOf(again.system).cue.gain.settled).toBe(0);
		expect(busesOf(again.system).voice.gain.settled).toBe(gainFor(1));
	});

	it("is not changed by a preset", async () => {
		const { system } = await running();
		const preset = system.prefs;
		system.setMuted(true);
		system.setPrefs(preset);
		expect(system.prefs.muted).toBe(true);
		expect(busesOf(system).cue.gain.settled).toBe(0);
	});
});

describe("AudioSystem: the Pomodoro chimes", () => {
	const ARPEGGIOS = {
		focus: [523.25, 659.25, 783.99],
		break: [783.99, 659.25, 523.25],
		"long-break": [261.63, 392, 523.25],
	} as const;

	it("has one for each phase", () => {
		expect([...CHIME_IDS]).toEqual(Object.keys(ARPEGGIOS));
	});

	for (const [chime, hz] of Object.entries(ARPEGGIOS)) {
		it(`plays ${chime} as 1.x's arpeggio on the cue bus`, async () => {
			const { system, context } = await running();
			system.chime(chime as keyof typeof ARPEGGIOS);
			const arpeggio = context.oscillators.map((o) => ({
				wave: o.type,
				hz: o.frequency.scheduled[0]?.value,
				at: Number(((o.startedAt ?? 0) - 4).toFixed(2)),
				lasts: Number(((o.stoppedAt ?? 0) - (o.startedAt ?? 0)).toFixed(2)),
			}));
			expect(arpeggio).toEqual(
				hz.map((value, i) => ({
					wave: "sine",
					hz: value,
					at: Number((i * 0.18).toFixed(2)),
					lasts: 0.52,
				})),
			);
			const [first] = context.oscillators;
			if (!first) throw new Error("no note");
			const { envelope } = played(first);
			expect(envelope.connections).toContain(busesOf(system).cue);
			const peak = envelope.gain.scheduled.find((e) => e.type === "ramp");
			expect(peak?.value).toBeCloseTo(0.16);
		});
	}

	it("sounds with Interface Sounds and the tick off", async () => {
		const { system, context } = await running();
		system.setInterfaceSounds(false);
		system.setTick(false);
		system.chime("focus");
		expect(context.oscillators).toHaveLength(3);
	});

	it("wakes the sound itself, once the page has had a gesture", async () => {
		const gone = setup({ active: false });
		gone.system.chime("break");
		expect(gone.contexts.made).toHaveLength(0);
		const here = setup();
		here.system.chime("break");
		await settled();
		expect(here.contexts.last.oscillators).toHaveLength(3);
	});
});

describe("AudioSystem: iOS playback", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("asks for the playback audio session where the browser has one", async () => {
		const audioSession = { type: "auto" };
		vi.stubGlobal("navigator", { audioSession });
		await setup().system.unlock();
		expect(audioSession.type).toBe("playback");
	});

	it("adds nothing where the browser has none, and survives one that refuses", async () => {
		const navigator = {};
		vi.stubGlobal("navigator", navigator);
		expect(await setup().system.unlock()).toBe(true);
		expect(navigator).toEqual({});
		vi.stubGlobal("navigator", {
			audioSession: Object.freeze({ type: "auto" }),
		});
		expect(await setup().system.unlock()).toBe(true);
	});

	it("touches nothing until the sound starts", () => {
		const audioSession = { type: "auto" };
		vi.stubGlobal("navigator", { audioSession });
		setup();
		expect(audioSession.type).toBe("auto");
	});
});

describe("AudioSystem: sound prefs on this device", () => {
	it("saves the new choices beside the old ones", () => {
		const { system, storage } = setup();
		system.setSoundSet("woodblock");
		system.setInterfaceSounds(false);
		system.setMuted(true);
		expect(JSON.parse(storage.data.get(AUDIO_PREFS_KEY) ?? "{}")).toMatchObject(
			{ soundSet: "woodblock", interfaceSounds: false, muted: true },
		);
	});
});
