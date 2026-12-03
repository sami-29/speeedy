import type { RecordedBedId } from "./beds.ts";
import { fillNoise, type NoiseKind } from "./noise.ts";

/**
 * The synthesized sound each recorded bed plays while its recording downloads, and whenever
 * it cannot: filtered noise with the odd raindrop, cup or crackle in it, as the Sound lab
 * prototype tuned them. Everything is looped buffers, so nothing runs on a timer.
 */
export type StandInSource =
	| NoiseKind
	| "drops"
	| "murmur"
	| "clinks"
	| "crackle";

export type StandInLayer = {
	source: StandInSource;
	/** How long its loop is. The lengths differ, so the layers do not repeat together. */
	seconds: number;
	gain: number;
	filter?: {
		type: "lowpass" | "highpass" | "bandpass";
		hz: number;
		q: number;
	};
};

export const STAND_INS: Record<
	RecordedBedId,
	{
		/** Brings the whole stand-in to about the loudness of the recording. */
		level: number;
		layers: readonly StandInLayer[];
	}
> = {
	rain: {
		level: 0.85,
		layers: [
			{
				source: "pink",
				seconds: 6,
				gain: 0.7,
				filter: { type: "highpass", hz: 900, q: 0.7 },
			},
			{
				source: "brown",
				seconds: 6,
				gain: 0.5,
				filter: { type: "lowpass", hz: 500, q: 0.7 },
			},
			{ source: "drops", seconds: 13, gain: 1 },
		],
	},
	cafe: {
		level: 0.75,
		layers: [
			{
				source: "brown",
				seconds: 6,
				gain: 1.2,
				filter: { type: "bandpass", hz: 350, q: 0.8 },
			},
			{
				source: "murmur",
				seconds: 11,
				gain: 1,
				filter: { type: "bandpass", hz: 1100, q: 1.5 },
			},
			{ source: "clinks", seconds: 13, gain: 1 },
		],
	},
	fire: {
		level: 0.22,
		layers: [
			{
				source: "brown",
				seconds: 6,
				gain: 1.2,
				filter: { type: "lowpass", hz: 300, q: 0.7 },
			},
			{ source: "crackle", seconds: 13, gain: 1 },
		],
	},
};

type Random = () => number;

/** A short sine that falls to half its pitch as it dies away: a raindrop, or a cup. */
type Ping = {
	perSecond: number;
	hz: readonly [number, number];
	gain: (random: Random) => number;
	seconds: number;
};

const DROPS: Ping = {
	perSecond: 14,
	hz: [2000, 5000],
	gain: (random) => 0.02 * random(),
	seconds: 0.02,
};
const CLINKS: Ping = {
	perSecond: 0.2,
	hz: [2600, 4100],
	gain: () => 0.03,
	seconds: 0.25,
};

const CRACKLES_PER_SECOND = 5;
const CRACKLE_SECONDS = 0.015;
/** How far a sound has died away by its end. */
const SILENCE = 0.0001;

/** Scatter events over the loop. One that runs past the end carries on at the start. */
function scatter(
	data: Float32Array,
	count: number,
	length: number,
	random: Random,
	event: () => (i: number) => number,
): void {
	for (let n = 0; n < count; n++) {
		const start = Math.floor(random() * data.length);
		const sample = event();
		for (let i = 0; i < length; i++) {
			const at = (start + i) % data.length;
			data[at] = Math.min(Math.max((data[at] ?? 0) + sample(i), -1), 1);
		}
	}
}

function pings(
	ping: Ping,
	data: Float32Array,
	sampleRate: number,
	random: Random,
): void {
	const length = Math.round(ping.seconds * sampleRate);
	const count = Math.max(
		1,
		Math.round((data.length / sampleRate) * ping.perSecond),
	);
	scatter(data, count, length, random, () => {
		const [low, high] = ping.hz;
		const hz = low + random() * (high - low);
		const gain = Math.max(ping.gain(random), SILENCE);
		let phase = 0;
		return (i) => {
			const t = i / length;
			phase += (2 * Math.PI * hz * 0.5 ** t) / sampleRate;
			return Math.sin(phase) * gain * (SILENCE / gain) ** t;
		};
	});
}

/** Bursts of high noise, a few a second: wood catching. */
function crackle(data: Float32Array, sampleRate: number, random: Random): void {
	const length = Math.round(CRACKLE_SECONDS * sampleRate);
	const count = Math.max(
		1,
		Math.round((data.length / sampleRate) * CRACKLES_PER_SECOND),
	);
	scatter(data, count, length, random, () => {
		const hz = 1500 + random() * 3000;
		const keep = 1 / (1 + (2 * Math.PI * hz) / sampleRate);
		const gain = Math.max(0.15 * random(), SILENCE);
		let before = 0;
		let out = 0;
		return (i) => {
			const white = random() - 0.5;
			out = keep * (out + white - before);
			before = white;
			return out * gain * (SILENCE / gain) ** (i / length);
		};
	});
}

/** Pink noise whose level wanders, as talk across a room does. */
function murmur(data: Float32Array, sampleRate: number, random: Random): void {
	fillNoise("pink", data, random);
	const steps = Math.max(1, Math.round(data.length / sampleRate / 0.4));
	const targets = Array.from({ length: steps }, () => 0.1 + random() * 0.35);
	const glide = 1 - Math.exp(-1 / (0.2 * sampleRate));
	const target = (i: number) =>
		targets[Math.floor((i * steps) / data.length)] ?? 0;
	let level = target(0);
	// Once round without writing, so the level at the end runs into the level at the start.
	for (let i = 0; i < data.length; i++) level += (target(i) - level) * glide;
	for (let i = 0; i < data.length; i++) {
		level += (target(i) - level) * glide;
		data[i] = (data[i] ?? 0) * level;
	}
}

/** Fill `data`, which starts silent, with one layer's loop. */
export function fillStandIn(
	source: StandInSource,
	data: Float32Array,
	sampleRate: number,
	random: Random = Math.random,
): void {
	if (source === "drops") pings(DROPS, data, sampleRate, random);
	else if (source === "clinks") pings(CLINKS, data, sampleRate, random);
	else if (source === "crackle") crackle(data, sampleRate, random);
	else if (source === "murmur") murmur(data, sampleRate, random);
	else fillNoise(source, data, random);
}
