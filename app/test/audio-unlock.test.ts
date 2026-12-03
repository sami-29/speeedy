import { describe, expect, it } from "vitest";
import {
	UNLOCK_CHIME_IDS,
	UNLOCK_HERO_S,
	UNLOCK_SWEEP_S,
	type UnlockChimeId,
} from "../src/lib/audio/sets.ts";
import {
	type AudioSystem,
	createAudioSystem,
} from "../src/lib/audio/system.ts";
import {
	type FakeGain,
	type FakeOscillator,
	fakeContexts,
	memoryStorage,
} from "./fake-audio.ts";

/** The clock the unlock starts on. */
const NOW = 4;

async function running(storage = memoryStorage()) {
	const contexts = fakeContexts();
	const system = createAudioSystem({
		createContext: contexts.create,
		storage,
		hasUserActivation: () => true,
	});
	await system.unlock();
	const context = contexts.last;
	context.currentTime = NOW;
	return { system, context, storage };
}

const cueOf = (system: AudioSystem) =>
	(system.buses as unknown as Record<"cue", FakeGain>).cue;

/** One struck note: its pitch, and when its envelope peaks, from the unlock's start. */
function note(oscillator: FakeOscillator) {
	const level = oscillator.connections[0] as FakeGain;
	const envelope = level.connections[0] as FakeGain;
	const peak = envelope.gain.scheduled.find((event) => event.type === "ramp");
	return {
		hz: Number((oscillator.frequency.scheduled[0]?.value ?? 0).toFixed(2)),
		peaksAt: Number(((peak?.time ?? 0) - NOW).toFixed(4)),
		gain: peak?.value ?? 0,
		envelope,
	};
}

describe("AudioSystem: the unlock chime", () => {
	it("offers Fifth, Small bell, Three up and Set blips, with Fifth the default", async () => {
		const { system } = await running();
		expect([...UNLOCK_CHIME_IDS]).toEqual(["fifth", "bell", "three", "blips"]);
		expect(system.prefs.unlockChime).toBe("fifth");
	});

	it("plays Fifth as 880 Hz, then 1318.5 Hz 70 ms later, peaking on the hero beat", async () => {
		const { system, context } = await running();
		system.unlockChime();
		const notes = context.oscillators.map(note);
		expect(notes.map(({ hz, peaksAt }) => ({ hz, peaksAt }))).toEqual([
			{ hz: 880, peaksAt: UNLOCK_HERO_S },
			{ hz: 1318.5, peaksAt: Number((UNLOCK_HERO_S + 0.07).toFixed(4)) },
		]);
		expect(notes[0]?.envelope.connections).toContain(cueOf(system));
	});

	// The main hit of each chime is its loudest note; it peaks on the hero beat.
	for (const chime of UNLOCK_CHIME_IDS) {
		it(`lands the peak of ${chime} on the hero beat`, async () => {
			const { system, context } = await running();
			system.setUnlockChime(chime);
			system.unlockChime();
			const notes = context.oscillators.map(note);
			expect(notes.length).toBeGreaterThan(0);
			const loudest = Math.max(...notes.map((each) => each.gain));
			const main = notes.find((each) => each.gain === loudest);
			expect(main?.peaksAt).toBe(UNLOCK_HERO_S);
			// Nothing peaks before the unlock starts.
			for (const each of notes) expect(each.peaksAt).toBeGreaterThan(0);
		});
	}

	it("starts later when the caller gives a start time, keeping the peak on its hero beat", async () => {
		const { system, context } = await running();
		system.unlockChime(0.5);
		expect(context.oscillators.map((each) => note(each).peaksAt)).toEqual([
			Number((UNLOCK_HERO_S + 0.5).toFixed(4)),
			Number((UNLOCK_HERO_S + 0.57).toFixed(4)),
		]);
	});

	it("starts now for a start time already past or not a number", async () => {
		for (const start of [-1, Number.NaN]) {
			const { system, context } = await running();
			system.unlockChime(start);
			expect(note(context.oscillators[0] as FakeOscillator).peaksAt).toBe(
				UNLOCK_HERO_S,
			);
		}
	});

	it("plays Set blips in the active Sound Set's timbre", async () => {
		const { system, context } = await running();
		system.setSoundSet("woodblock");
		system.setUnlockChime("blips");
		system.unlockChime();
		const waves = context.oscillators.map((each) => each.type);
		expect(waves).toEqual(["triangle", "triangle"]);
		// Woodblock plays a blip at 1.4 times its note.
		expect(context.oscillators.map((each) => note(each).hz)).toEqual([
			Number((880 * 1.4).toFixed(2)),
			Number((1318.5 * 1.4).toFixed(2)),
		]);
	});

	it("previews a chime without choosing it, even with Chime on unlock off", async () => {
		const { system, context } = await running();
		system.setChimeOnUnlock(false);
		system.previewUnlock("bell");
		expect(system.prefs.unlockChime).toBe("fifth");
		expect(context.oscillators.map((each) => note(each).hz)[0]).toBe(1046.5);
	});

	it("keeps the choice and the two switches on this device", async () => {
		const storage = memoryStorage();
		const { system } = await running(storage);
		system.setUnlockChime("three");
		system.setSweepTick(true);
		system.setChimeOnUnlock(false);
		const again = await running(storage);
		expect(again.system.prefs.unlockChime).toBe("three");
		expect(again.system.prefs.sweepTick).toBe(true);
		expect(again.system.prefs.chimeOnUnlock).toBe(false);
	});

	it("refuses a chime it does not have", async () => {
		const { system } = await running();
		system.setUnlockChime("kazoo" as UnlockChimeId);
		expect(system.prefs.unlockChime).toBe("fifth");
	});
});

describe("AudioSystem: Tick the sweep", () => {
	it("is off by default: the unlock plays the chime alone", async () => {
		const { system, context } = await running();
		expect(system.prefs.sweepTick).toBe(false);
		system.unlockChime();
		expect(context.oscillators).toHaveLength(2);
	});

	it("plays 23 ticks over the sweep, rising from 660 to 880 Hz, before the chime", async () => {
		const { system, context } = await running();
		system.setSweepTick(true);
		system.unlockChime();
		const ticks = context.oscillators.slice(0, 23).map((each) => ({
			hz: note(each).hz,
			at: Number(((each.startedAt ?? 0) - NOW).toFixed(4)),
		}));
		expect(ticks).toHaveLength(23);
		expect(ticks[0]).toEqual({ hz: 660, at: 0 });
		expect(ticks[22]).toEqual({ hz: 880, at: UNLOCK_SWEEP_S });
		for (let i = 1; i < ticks.length; i++) {
			expect(ticks[i]?.hz).toBeGreaterThan(ticks[i - 1]?.hz ?? 0);
			expect(ticks[i]?.at).toBeGreaterThan(ticks[i - 1]?.at ?? 0);
		}
		// The chime still lands on the hero beat after the sweep.
		expect(context.oscillators.slice(23).map(note)[0]?.peaksAt).toBe(
			UNLOCK_HERO_S,
		);
	});

	it("ticks in the active Sound Set", async () => {
		const { system, context } = await running();
		system.setSoundSet("glass");
		system.setSweepTick(true);
		system.unlockChime();
		const first = context.oscillators[0];
		if (!first) throw new Error("no tick");
		// Glass plays a blip at 2.1 times its note.
		expect(note(first).hz).toBe(Number((660 * 2.1).toFixed(2)));
	});
});

describe("AudioSystem: when the unlock is silent", () => {
	it("is silent with Chime on unlock off", async () => {
		const { system, context } = await running();
		system.setSweepTick(true);
		system.setChimeOnUnlock(false);
		system.unlockChime();
		expect(context.oscillators).toHaveLength(0);
	});

	it("is silent whenever Interface Sounds is off", async () => {
		const { system, context } = await running();
		system.setInterfaceSounds(false);
		system.unlockChime();
		expect(context.oscillators).toHaveLength(0);
	});

	it("is silent while muted", async () => {
		const { system, context } = await running();
		system.setMuted(true);
		system.unlockChime();
		system.previewUnlock("fifth");
		expect(context.oscillators).toHaveLength(0);
	});
});
