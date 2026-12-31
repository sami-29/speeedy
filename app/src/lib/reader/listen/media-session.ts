import { type Engine, sentenceBounds } from "@speeedy/engine";

type Action = "play" | "pause" | "seekbackward" | "seekforward";

/** The parts of the browser Listen needs to show up on a lock screen or media keys. */
export type MediaDevice = {
	session: {
		metadata: unknown;
		playbackState: "none" | "paused" | "playing";
		setActionHandler(action: Action, handler: (() => void) | null): void;
	};
	metadata: (init: { title: string; artist: string }) => unknown;
	/**
	 * A silent sound that loops while Listen plays. Browsers show media controls only for a
	 * page playing a media element, and neither Web Audio nor the browser's voices are one.
	 */
	keepAlive: { play(): Promise<unknown>; pause(): void };
};

export type MediaSessionOptions = {
	engine: Engine;
	/** Start reading, as the Play button does. Defaults to playing the Engine. */
	play?: () => void;
	/** The text's title, as the device shows it. */
	title: string;
	artist: string;
	/** Undefined where the browser has no Media Session. */
	device: MediaDevice | undefined;
};

/**
 * Hands Listen to the device while it is open: the title, whether it plays, and play, pause
 * and a sentence's seek either way, from the lock screen, a notification or media keys.
 * Returns a function that hands it all back.
 */
export function attachMediaSession(options: MediaSessionOptions): () => void {
	const { engine, device } = options;
	if (!device) return () => {};
	const { session, keepAlive } = device;

	const nextSentence = () => {
		const frames = engine.timeline.frames;
		if (frames.length === 0) return;
		const next = frames[sentenceBounds(frames, engine.index).to + 1];
		if (next) engine.seek(next.position);
	};

	const actions: Record<Action, () => void> = {
		play: options.play ?? (() => engine.play()),
		pause: () => engine.pause(),
		seekbackward: () => engine.back("sentence"),
		seekforward: nextSentence,
	};

	const handle = (action: Action, handler: (() => void) | null) => {
		try {
			session.setActionHandler(action, handler);
		} catch {
			// A browser that does not know this control: the others still work.
		}
	};

	const playing = () => {
		session.playbackState = "playing";
		// Refused without a gesture: Listen plays on, only without the device's controls.
		keepAlive.play().catch(() => {});
	};
	const paused = () => {
		session.playbackState = "paused";
		keepAlive.pause();
	};

	session.metadata = device.metadata({
		title: options.title,
		artist: options.artist,
	});
	for (const action of Object.keys(actions) as Action[]) {
		handle(action, actions[action]);
	}
	if (engine.playing) playing();
	else paused();
	const stops = [
		engine.on("play", playing),
		engine.on("pause", paused),
		engine.on("end", paused),
	];

	return () => {
		for (const stop of stops) stop();
		for (const action of Object.keys(actions) as Action[]) {
			handle(action, null);
		}
		keepAlive.pause();
		session.metadata = null;
		session.playbackState = "none";
	};
}

/** Chrome shows controls only for a sound of 5 seconds or more. */
const SILENCE_S = 10;
const SILENCE_RATE = 8000;
const HEADER_BYTES = 44;

/** A WAV file of silence, made here so nothing is downloaded: 8-bit mono PCM. */
export function silentWav(): Uint8Array<ArrayBuffer> {
	const length = SILENCE_S * SILENCE_RATE;
	const bytes = new Uint8Array(HEADER_BYTES + length);
	const view = new DataView(bytes.buffer);
	const text = (at: number, value: string) => {
		for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
	};
	text(0, "RIFF");
	view.setUint32(4, HEADER_BYTES - 8 + length, true);
	text(8, "WAVE");
	text(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // one channel
	view.setUint32(24, SILENCE_RATE, true);
	view.setUint32(28, SILENCE_RATE, true); // bytes a second
	view.setUint16(32, 1, true); // bytes a sample
	view.setUint16(34, 8, true); // bits a sample
	text(36, "data");
	view.setUint32(40, length, true);
	bytes.fill(128, HEADER_BYTES);
	return bytes;
}

let silence: string | undefined;

/** This browser's Media Session and silent sound, or undefined where it has none. */
export function browserMediaDevice(): MediaDevice | undefined {
	if (!navigator.mediaSession || typeof MediaMetadata !== "function") {
		return undefined;
	}
	let element: HTMLAudioElement | undefined;
	return {
		session: navigator.mediaSession,
		metadata: (init) => new MediaMetadata(init),
		keepAlive: {
			play() {
				if (!element) {
					silence ??= URL.createObjectURL(
						new Blob([silentWav()], { type: "audio/wav" }),
					);
					element = new Audio(silence);
					element.loop = true;
				}
				return element.play();
			},
			pause() {
				element?.pause();
			},
		},
	};
}
