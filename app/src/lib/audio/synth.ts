import type { Note } from "./sets.ts";
import type { AudioContextLike, AudioNodeLike, BufferLike } from "./system.ts";

/**
 * The notes were tuned with the cue bus at a gain of 0.5. The default cue volume is a gain
 * of 0.25 (`gainFor(0.5)`), so a note plays at twice its level and sounds as tuned.
 */
const TRIM = 2;
const ATTACK_S = 0.002;
/** A note peaks this long after it starts: its attack. */
export const PEAK_S = ATTACK_S;
const FALL_S = 0.01;
const TAIL_S = 0.02;
/** As low as an exponential ramp can go: it cannot reach 0. */
const SILENT = 0.0001;
/** Where in the noise buffer a note's noise may start, so no two strikes are the same. */
const NOISE_SPREAD_S = 3;

/**
 * Schedule one note at `hz` into `destination`, to start at `when` on the context's clock.
 * `noise` gives the buffer of white noise a noisy note mixes in. The nodes let go of each
 * other once the note has played.
 */
export function scheduleNote(
	context: AudioContextLike,
	destination: AudioNodeLike,
	note: Note,
	hz: number,
	when: number,
	noise: () => BufferLike,
): void {
	const end = when + note.seconds + TAIL_S;
	const envelope = context.createGain();
	envelope.gain.setValueAtTime(0, when);
	envelope.gain.linearRampToValueAtTime(note.gain * TRIM, when + ATTACK_S);
	envelope.gain.exponentialRampToValueAtTime(
		SILENT,
		when + note.seconds + FALL_S,
	);
	envelope.connect(destination);

	const oscillator = context.createOscillator();
	oscillator.type = note.wave;
	oscillator.frequency.setValueAtTime(hz, when);
	if (note.sweep !== 1) {
		oscillator.frequency.exponentialRampToValueAtTime(
			hz * note.sweep,
			when + note.seconds,
		);
	}
	const tone = context.createGain();
	tone.gain.value = 1 - note.noise;
	oscillator.connect(tone);
	tone.connect(envelope);
	const made: AudioNodeLike[] = [oscillator, tone, envelope];

	if (note.noise > 0) {
		const source = context.createBufferSource();
		source.buffer = noise();
		const filter = context.createBiquadFilter();
		filter.type = note.highpass ? "highpass" : "bandpass";
		filter.frequency.value = note.highpass ?? hz * 2;
		filter.Q.value = note.highpass ? 0.7 : 4;
		const level = context.createGain();
		level.gain.value = note.noise * 3;
		source.connect(filter);
		filter.connect(level);
		level.connect(envelope);
		source.start(when, Math.random() * NOISE_SPREAD_S);
		source.stop(end);
		made.push(source, filter, level);
	}

	oscillator.start(when);
	oscillator.stop(end);
	oscillator.onended = () => {
		for (const node of made) node.disconnect();
	};
}
