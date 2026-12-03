import type { AudioTimeSource } from "@speeedy/engine";
import { fillNoise, type NoiseKind } from "./noise.ts";
import {
	AMBIENT_KINDS,
	type AmbientKind,
	type AudioPrefs,
	audioPrefsFrom,
	BUSES,
	type BusName,
	clampPitch,
	clampVolume,
	DEFAULT_AUDIO_PREFS,
	loadAudioPrefs,
	saveAudioPrefs,
} from "./prefs.ts";
import {
	CHIME_GAP_S,
	CHIME_NOTE,
	CHIMES,
	type ChimeId,
	KNOCK_HZ,
	type Note,
	PRESS_HZ,
	type PressKind,
	type Punctuation,
	SOUND_SET_IDS,
	SOUND_SETS,
	type SoundSetId,
	SWEEP_GAIN,
	SWEEP_HZ,
	TICK_HZ,
	TWO_NOTE,
	UNLOCK_BLIPS,
	UNLOCK_CHIME_IDS,
	UNLOCK_CHIMES,
	UNLOCK_HERO_S,
	UNLOCK_SWEEP_S,
	UNLOCK_TICKS,
	type UnlockChimeId,
} from "./sets.ts";
import { PEAK_S, scheduleNote } from "./synth.ts";

/** The slice of the Web Audio API the AudioSystem uses. A fake stands in for it in tests. */
export interface AudioParamLike {
	value: number;
	setValueAtTime(value: number, time: number): unknown;
	linearRampToValueAtTime(value: number, time: number): unknown;
	exponentialRampToValueAtTime(value: number, time: number): unknown;
	setTargetAtTime(value: number, time: number, timeConstant: number): unknown;
	cancelScheduledValues(time: number): unknown;
}

export interface AudioNodeLike {
	connect(destination: AudioNodeLike): unknown;
	disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
	readonly gain: AudioParamLike;
}

export interface FilterLike extends AudioNodeLike {
	type: string;
	readonly frequency: AudioParamLike;
	readonly Q: AudioParamLike;
}

export interface BufferLike {
	readonly duration?: number;
	readonly sampleRate?: number;
	readonly length?: number;
	getChannelData(channel: number): Float32Array;
}

export interface BufferSourceLike extends AudioNodeLike {
	buffer: BufferLike | null;
	loop: boolean;
	readonly playbackRate?: AudioParamLike;
	onended?: (() => void) | null;
	start(time?: number, offset?: number, duration?: number): void;
	stop(time?: number): void;
}

export interface OscillatorLike extends AudioNodeLike {
	type: string;
	readonly frequency: AudioParamLike;
	onended?: (() => void) | null;
	start(time?: number): void;
	stop(time?: number): void;
}

export interface AudioContextLike extends AudioTimeSource {
	readonly state: string;
	readonly sampleRate: number;
	readonly destination: AudioNodeLike;
	createGain(): GainNodeLike;
	createBufferSource(): BufferSourceLike;
	createOscillator(): OscillatorLike;
	createBiquadFilter(): FilterLike;
	createBuffer(
		channels: number,
		length: number,
		sampleRate: number,
	): BufferLike;
	decodeAudioData?(audioData: ArrayBuffer): Promise<BufferLike>;
	resume(): Promise<void>;
	close(): Promise<void>;
	addEventListener(type: "statechange", listener: () => void): void;
	removeEventListener(type: "statechange", listener: () => void): void;
}

/** What `arm` listens on: the window, or anything with the same two methods. */
export type EventTargetLike = Pick<
	EventTarget,
	"addEventListener" | "removeEventListener"
>;

/** How far the ambient bed drops under a voice (a gain, 1 is no drop). */
export const DUCK_LEVEL = 0.25;
/** How long the bed stays down after the voice stops, so the gap between sentences does not pump. */
export const DUCK_HOLD_S = 0.6;
const DUCK_ATTACK_TC = 0.05;
const DUCK_RELEASE_TC = 0.3;

const FADE_IN_S = 0.4;
const FADE_OUT_S = 0.5;
/** A volume change glides over a few time constants of this, so it makes no zipper noise. */
const VOLUME_TC = 0.02;
/** Seconds of noise generated once per kind and looped. */
const NOISE_SECONDS = 6;

/** Between the three notes of a Sound Set's preview. */
const PREVIEW_GAP_S = 0.14;
const PREVIEW: readonly Punctuation[] = ["word", "clause", "sentence"];
/** A sound that could not start within this of being asked for is dropped, not played late. */
const LATE_MS = 1000;

/** The gain for a volume: squared, so the slider follows how loudness is heard, not the signal. */
export const gainFor = (volume: number): number => volume * volume;

const GESTURES = ["pointerup", "touchend", "keydown", "click"] as const;
const WAKES = ["pageshow", "focus", "visibilitychange"] as const;

export type AudioState = "locked" | "suspended" | "running";

export type AudioSystemOptions = {
	/** Make the AudioContext. Called at most once at a time, and only from `unlock`. */
	createContext: () => AudioContextLike;
	/** Where the device-only preferences live. Without it they last for the visit. */
	storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
	/**
	 * Whether the page has had a user gesture, without which the browser refuses to start a
	 * context. Where the browser cannot say, the answer is yes.
	 */
	hasUserActivation?: () => boolean;
};

/**
 * The page's sound. Beside the beds and a voice, it plays the cues: Interface Sounds, the
 * Word Tick and the Pomodoro chimes, all on the cue bus and all silent while muted.
 */
export interface AudioSystem {
	/** The one AudioContext, or nothing until a gesture unlocked it. The audio Clock reads this. */
	readonly context: AudioContextLike | undefined;
	/** `locked` before there is a context, then `running`, or `suspended` when the browser stopped it. */
	readonly state: AudioState;
	/** Where a sound plays into: the inputs of the three buses. Nothing until unlocked. */
	readonly buses: Readonly<Record<BusName, AudioNodeLike>> | undefined;
	readonly prefs: AudioPrefs;
	/**
	 * Make the context if it is not there and start it. Call it from a gesture's handler: the
	 * context is made before the first await, which is what the browsers' autoplay rules want.
	 * Resolves to whether the context is running.
	 */
	unlock(): Promise<boolean>;
	/**
	 * Listen on the page for the gestures that unlock sound once reading wants it (an ambient
	 * choice or the tick, and no mute), and for the page coming back (focus, pageshow,
	 * visibility), which restarts a context the system stopped. Returns a function that stops
	 * listening.
	 */
	arm(target: EventTargetLike): () => void;
	setVolume(bus: BusName, volume: number): void;
	setAmbient(kind: AmbientKind): void;
	/** The Word Tick's switch. */
	setTick(on: boolean): void;
	/** The tick's pitch, as a multiple of its note. */
	setTickPitch(pitch: number): void;
	setInterfaceSounds(on: boolean): void;
	setSoundSet(set: SoundSetId): void;
	/** The master mute over the cue and ambient buses. The voice bus is not touched. */
	setMuted(on: boolean): void;
	/** Every preference at once, as a preset applies them. Mute stays as the reader left it. */
	setPrefs(next: AudioPrefs): void;
	/** The reader is reading: the ambient noise plays while this is true. */
	setReading(reading: boolean): void;
	/** A voice is speaking: the ambient bed ducks under it. */
	setVoiceActive(active: boolean): void;
	/**
	 * The Word Tick, pitched by how the word ends. Silent while it is switched off or the
	 * context is not running: a tick never starts the sound itself.
	 */
	tick(punctuation?: Punctuation): void;
	/**
	 * The Interface Sound for what was pressed, if the reader has them on. Call it from the
	 * press: the first one makes and starts the context.
	 */
	press(kind: PressKind): void;
	/** Hear a Sound Set without choosing it: its tick for a word, a clause and a sentence end. */
	preview(set: SoundSetId): void;
	/** The chime for a Pomodoro phase that is starting. */
	chime(chime: ChimeId): void;
	/**
	 * The sound of an achievement unlocking, starting now: the sweep's ticks if "Tick the
	 * sweep" is on, then the chosen chime with its peak on the hero beat. Silent unless
	 * "Chime on unlock" and Interface Sounds are on, and silent while muted.
	 */
	unlockChime(): void;
	/** Hear an unlock chime without choosing it. Only mute silences it. */
	previewUnlock(chime: UnlockChimeId): void;
	setUnlockChime(chime: UnlockChimeId): void;
	setSweepTick(on: boolean): void;
	setChimeOnUnlock(on: boolean): void;
	/** Called when the state or the preferences change. */
	subscribe(listener: () => void): () => void;
	/** Stop everything, close the context and let go of the page. */
	dispose(): void;
}

type Bed = { kind: NoiseKind; source: BufferSourceLike; fade: GainNodeLike };

type Graph = {
	context: AudioContextLike;
	master: GainNodeLike;
	buses: Record<BusName, GainNodeLike>;
	/** The ambient bed's ducking gain, before its bus. */
	duck: GainNodeLike;
	noise: Map<NoiseKind, BufferLike>;
	bed: Bed | undefined;
	onState: () => void;
};

/**
 * Where the browser has an audio session (iOS), ask for "playback", the kind of sound a
 * reader started on purpose: reading sound and Listen are then treated alike.
 */
function claimPlayback() {
	if (typeof navigator === "undefined") return;
	const session = (navigator as { audioSession?: { type: string } })
		.audioSession;
	if (!session) return;
	try {
		session.type = "playback";
	} catch {
		// A browser that will not take it keeps its own default.
	}
}

const defaultActivation = (): boolean => {
	const activation =
		typeof navigator === "undefined"
			? undefined
			: (navigator as { userActivation?: { hasBeenActive: boolean } })
					.userActivation;
	return activation ? activation.hasBeenActive : true;
};

/**
 * The one owner of the page's AudioContext. Voice, ambient noise and cues are three buses
 * into one master, each with its own volume; the ambient bus also runs through a ducking
 * gain that drops under any voice, always. Nothing is made until a gesture unlocks the
 * context, and nothing touches the network: the noise is generated here, once per kind.
 *
 * Browser voices (Web Speech) cannot be routed through Web Audio, so a voice tells the
 * system when it is speaking (`setVoiceActive`) and ducking follows that. A voice that
 * makes its own audio plays into `buses.voice` and says the same.
 */
export function createAudioSystem(options: AudioSystemOptions): AudioSystem {
	const hasUserActivation = options.hasUserActivation ?? defaultActivation;
	let prefs = loadAudioPrefs(options.storage);
	let graph: Graph | undefined;
	let reading = false;
	let voiceActive = false;
	let disposed = false;
	const subscribers = new Set<() => void>();
	const disarms = new Set<() => void>();

	const notify = () => {
		for (const subscriber of [...subscribers]) subscriber();
	};

	/** Whether reading has any sound to make. */
	const wanted = () => !prefs.muted && (prefs.ambient !== "none" || prefs.tick);
	const cuesSilent = () => prefs.muted || prefs.volumes.cue === 0;
	const busGain = (bus: BusName) =>
		prefs.muted && bus !== "voice" ? 0 : gainFor(prefs.volumes[bus]);

	function dropGraph(current: Graph) {
		current.context.removeEventListener("statechange", current.onState);
		if (graph === current) graph = undefined;
	}

	function buildGraph(context: AudioContextLike): Graph {
		const master = context.createGain();
		master.connect(context.destination);
		const bus = (name: BusName) => {
			const node = context.createGain();
			node.gain.value = busGain(name);
			node.connect(master);
			return node;
		};
		const buses = {
			voice: bus("voice"),
			ambient: bus("ambient"),
			cue: bus("cue"),
		};
		const duck = context.createGain();
		if (voiceActive) duck.gain.value = DUCK_LEVEL;
		duck.connect(buses.ambient);
		const made: Graph = {
			context,
			master,
			buses,
			duck,
			noise: new Map(),
			bed: undefined,
			onState: () => {
				// A closed context cannot be started again: the next unlock makes a new one.
				if (context.state === "closed") dropGraph(made);
				notify();
			},
		};
		context.addEventListener("statechange", made.onState);
		return made;
	}

	function ensureGraph(): Graph | undefined {
		if (disposed) return undefined;
		if (graph && graph.context.state !== "closed") return graph;
		if (graph) dropGraph(graph);
		claimPlayback();
		let context: AudioContextLike;
		try {
			context = options.createContext();
		} catch {
			// A browser without Web Audio: there is no sound, and nothing else breaks.
			return undefined;
		}
		graph = buildGraph(context);
		syncAmbient();
		notify();
		return graph;
	}

	async function start(current: Graph): Promise<boolean> {
		if (current.context.state === "running") return true;
		try {
			await current.context.resume();
		} catch {
			return false;
		}
		return current.context.state === "running";
	}

	function unlock(): Promise<boolean> {
		const current = ensureGraph();
		return current ? start(current) : Promise.resolve(false);
	}

	/** Try to have a context if the reader reads and wants sound, without breaking autoplay rules. */
	function kickoff() {
		if (!reading || !wanted() || disposed) return;
		if (graph || hasUserActivation()) void unlock();
	}

	function noiseBuffer(current: Graph, kind: NoiseKind): BufferLike {
		const cached = current.noise.get(kind);
		if (cached) return cached;
		const { context } = current;
		const buffer = context.createBuffer(
			1,
			Math.round(context.sampleRate * NOISE_SECONDS),
			context.sampleRate,
		);
		fillNoise(kind, buffer.getChannelData(0));
		current.noise.set(kind, buffer);
		return buffer;
	}

	function fadeOut(current: Graph, bed: Bed, immediately = false) {
		const now = current.context.currentTime;
		const { fade, source } = bed;
		fade.gain.cancelScheduledValues(now);
		fade.gain.setValueAtTime(fade.gain.value, now);
		fade.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
		try {
			source.stop(immediately ? now : now + FADE_OUT_S + 0.05);
		} catch {
			// Already stopped.
		}
		source.onended = () => {
			source.disconnect();
			fade.disconnect();
		};
	}

	function syncAmbient() {
		const current = graph;
		if (!current) return;
		const wantedKind: NoiseKind | undefined =
			reading && prefs.ambient !== "none" ? prefs.ambient : undefined;
		if (current.bed?.kind === wantedKind) return;
		if (current.bed) {
			fadeOut(current, current.bed);
			current.bed = undefined;
		}
		if (!wantedKind) return;
		const now = current.context.currentTime;
		const source = current.context.createBufferSource();
		source.buffer = noiseBuffer(current, wantedKind);
		source.loop = true;
		const fade = current.context.createGain();
		fade.gain.setValueAtTime(0, now);
		fade.gain.linearRampToValueAtTime(1, now + FADE_IN_S);
		source.connect(fade);
		fade.connect(current.duck);
		source.start(now);
		current.bed = { kind: wantedKind, source, fade };
	}

	/** Take the buses to where the preferences now put them. */
	function applyLevels() {
		if (!graph) return;
		for (const bus of BUSES) {
			graph.buses[bus].gain.setTargetAtTime(
				busGain(bus),
				graph.context.currentTime,
				VOLUME_TC,
			);
		}
	}

	function strike(current: Graph, note: Note, hz: number, when: number) {
		scheduleNote(current.context, current.buses.cue, note, hz, when, () =>
			noiseBuffer(current, "white"),
		);
	}

	function blip(
		current: Graph,
		set: SoundSetId,
		hz: number,
		when: number,
		louder = 1,
	) {
		const { blip: note, pitch } = SOUND_SETS[set];
		const played = louder === 1 ? note : { ...note, gain: note.gain * louder };
		strike(current, played, hz * pitch, when);
	}

	/**
	 * The unlock from `start`: the sweep's ticks, one as each of the Dial's ticks lights,
	 * then the chime, each main hit timed so it peaks on the hero beat.
	 */
	function playUnlock(current: Graph, chime: UnlockChimeId, start: number) {
		const set = prefs.soundSet;
		if (prefs.sweepTick) {
			const [low, high] = SWEEP_HZ;
			for (let i = 0; i < UNLOCK_TICKS; i++) {
				const share = i / (UNLOCK_TICKS - 1);
				blip(
					current,
					set,
					low * (high / low) ** share,
					start + share * UNLOCK_SWEEP_S,
					SWEEP_GAIN,
				);
			}
		}
		const hero = start + UNLOCK_HERO_S - PEAK_S;
		if (chime === "blips") {
			UNLOCK_BLIPS.hz.forEach((hz, i) => {
				blip(
					current,
					set,
					hz,
					hero + i * UNLOCK_BLIPS.gapSeconds,
					UNLOCK_BLIPS.gain,
				);
			});
			return;
		}
		for (const { hz, seconds, gain, at } of UNLOCK_CHIMES[chime]) {
			strike(
				current,
				{ wave: "sine", seconds, gain, sweep: 1, noise: 0 },
				hz,
				hero + at,
			);
		}
	}

	/**
	 * Play a cue now, or as soon as the context this call makes or wakes is running. Without
	 * a context and without a gesture yet, the browser would refuse one: there is no sound.
	 */
	function cue(play: (current: Graph, now: number) => void) {
		if (disposed || cuesSilent()) return;
		if (graph?.context.state === "running") {
			play(graph, graph.context.currentTime);
			return;
		}
		if (!graph && !hasUserActivation()) return;
		const current = ensureGraph();
		if (!current) return;
		const asked = Date.now();
		void start(current).then((running) => {
			if (!running || graph !== current || cuesSilent()) return;
			if (Date.now() - asked > LATE_MS) return;
			play(current, current.context.currentTime);
		});
	}

	function applyDuck() {
		const current = graph;
		if (!current) return;
		const { gain } = current.duck;
		const now = current.context.currentTime;
		gain.cancelScheduledValues(now);
		if (voiceActive) gain.setTargetAtTime(DUCK_LEVEL, now, DUCK_ATTACK_TC);
		else gain.setTargetAtTime(1, now + DUCK_HOLD_S, DUCK_RELEASE_TC);
	}

	function change(next: AudioPrefs) {
		prefs = next;
		saveAudioPrefs(options.storage, prefs);
		notify();
	}

	return {
		get context() {
			return graph?.context;
		},
		get state() {
			if (!graph) return "locked";
			return graph.context.state === "running" ? "running" : "suspended";
		},
		get buses() {
			return graph ? graph.buses : undefined;
		},
		get prefs() {
			return prefs;
		},
		unlock,
		arm(target) {
			const onGesture = () => {
				if (graph && graph.context.state !== "running") void start(graph);
				else if (!graph && wanted()) void unlock();
			};
			const onWake = () => {
				if (graph && graph.context.state !== "running") void start(graph);
			};
			for (const type of GESTURES) target.addEventListener(type, onGesture);
			for (const type of WAKES) target.addEventListener(type, onWake);
			const disarm = () => {
				for (const type of GESTURES)
					target.removeEventListener(type, onGesture);
				for (const type of WAKES) target.removeEventListener(type, onWake);
				disarms.delete(disarm);
			};
			disarms.add(disarm);
			return disarm;
		},
		setVolume(bus, volume) {
			const next = clampVolume(volume, DEFAULT_AUDIO_PREFS.volumes[bus]);
			change({ ...prefs, volumes: { ...prefs.volumes, [bus]: next } });
			applyLevels();
		},
		setAmbient(kind) {
			if (!AMBIENT_KINDS.includes(kind) || kind === prefs.ambient) return;
			change({ ...prefs, ambient: kind });
			kickoff();
			syncAmbient();
		},
		setTick(on) {
			if (on === prefs.tick) return;
			change({ ...prefs, tick: on });
			kickoff();
		},
		setTickPitch(pitch) {
			const next = clampPitch(pitch);
			if (next === prefs.tickPitch) return;
			change({ ...prefs, tickPitch: next });
		},
		setInterfaceSounds(on) {
			if (on === prefs.interfaceSounds) return;
			change({ ...prefs, interfaceSounds: on });
		},
		setSoundSet(set) {
			if (!SOUND_SET_IDS.includes(set) || set === prefs.soundSet) return;
			change({ ...prefs, soundSet: set });
		},
		setMuted(on) {
			if (on === prefs.muted) return;
			change({ ...prefs, muted: on });
			applyLevels();
			kickoff();
		},
		setPrefs(next) {
			change({ ...audioPrefsFrom(next), muted: prefs.muted });
			applyLevels();
			kickoff();
			syncAmbient();
		},
		setReading(next) {
			reading = next;
			kickoff();
			syncAmbient();
		},
		setVoiceActive(active) {
			if (active === voiceActive) return;
			voiceActive = active;
			applyDuck();
		},
		tick(punctuation = "word") {
			const current = graph;
			if (current?.context.state !== "running") return;
			if (!prefs.tick || cuesSilent()) return;
			const hz = TICK_HZ[punctuation] * prefs.tickPitch;
			blip(current, prefs.soundSet, hz, current.context.currentTime);
		},
		press(kind) {
			if (!prefs.interfaceSounds) return;
			cue((current, now) => {
				if (kind !== "toggle") {
					blip(current, prefs.soundSet, PRESS_HZ[kind], now);
				} else if (SOUND_SETS[prefs.soundSet].toggle === "knock") {
					blip(current, prefs.soundSet, KNOCK_HZ, now);
				} else {
					TWO_NOTE.hz.forEach((hz, i) => {
						strike(current, TWO_NOTE.note, hz, now + i * TWO_NOTE.gapSeconds);
					});
				}
			});
		},
		preview(set) {
			cue((current, now) => {
				PREVIEW.forEach((punctuation, i) => {
					const hz = TICK_HZ[punctuation] * prefs.tickPitch;
					blip(current, set, hz, now + i * PREVIEW_GAP_S);
				});
			});
		},
		chime(chime) {
			cue((current, now) => {
				CHIMES[chime].forEach((hz, i) => {
					strike(current, CHIME_NOTE, hz, now + i * CHIME_GAP_S);
				});
			});
		},
		unlockChime() {
			if (!prefs.chimeOnUnlock || !prefs.interfaceSounds) return;
			cue((current, now) => playUnlock(current, prefs.unlockChime, now));
		},
		previewUnlock(chime) {
			if (!UNLOCK_CHIME_IDS.includes(chime)) return;
			cue((current, now) => playUnlock(current, chime, now));
		},
		setUnlockChime(chime) {
			if (!UNLOCK_CHIME_IDS.includes(chime) || chime === prefs.unlockChime) {
				return;
			}
			change({ ...prefs, unlockChime: chime });
		},
		setSweepTick(on) {
			if (on === prefs.sweepTick) return;
			change({ ...prefs, sweepTick: on });
		},
		setChimeOnUnlock(on) {
			if (on === prefs.chimeOnUnlock) return;
			change({ ...prefs, chimeOnUnlock: on });
		},
		subscribe(listener) {
			subscribers.add(listener);
			return () => {
				subscribers.delete(listener);
			};
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			for (const disarm of [...disarms]) disarm();
			const current = graph;
			if (current) {
				if (current.bed) fadeOut(current, current.bed, true);
				current.bed = undefined;
				dropGraph(current);
				void current.context.close().catch(() => {});
			}
			subscribers.clear();
		},
	};
}
