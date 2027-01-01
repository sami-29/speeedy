import type { Engine } from "@speeedy/engine";

/** The part of a browser's wake lock sentinel this module uses. */
type Sentinel = {
	release(): Promise<void>;
	addEventListener(type: "release", listener: () => void): void;
};

/** The part of `navigator.wakeLock` this module uses. */
export type WakeLockApi = { request(type: "screen"): Promise<Sentinel> };

export type ScreenOnOptions = {
	/** Defaults to the browser's own. Absent where it has none. */
	wakeLock?: WakeLockApi | undefined;
	/** The page whose visibility is watched. Defaults to the document. */
	page?: {
		document: EventTarget & { readonly visibilityState: string };
	};
};

/**
 * Keeps the screen on while `engine` plays and the tab is visible, and lets go the moment it
 * pauses or ends, or the tab hides. The browser drops the lock by itself when the tab hides,
 * so it is asked for again when the tab comes back and the Engine is still playing (Listen
 * plays on in a hidden tab). A browser without the API, or one that refuses (low battery),
 * is not an error: reading carries on with the screen on its own timer. Returns a function
 * that lets go and stops listening.
 */
export function keepScreenOn(
	engine: Pick<Engine, "on" | "playing">,
	options: ScreenOnOptions = {},
): () => void {
	const wakeLock =
		"wakeLock" in options
			? options.wakeLock
			: typeof navigator === "undefined"
				? undefined
				: (navigator as { wakeLock?: WakeLockApi }).wakeLock;
	if (!wakeLock) return () => {};
	const view = options.page?.document ?? document;

	let sentinel: Sentinel | undefined;
	let requesting = false;
	let stopped = false;

	const wanted = () =>
		!stopped && engine.playing && view.visibilityState !== "hidden";

	const letGo = () => {
		const held = sentinel;
		sentinel = undefined;
		held?.release().catch(() => {});
	};

	const hold = () => {
		if (sentinel || requesting) return;
		let request: Promise<Sentinel>;
		try {
			request = wakeLock.request("screen");
		} catch {
			return;
		}
		requesting = true;
		request.then(
			(granted) => {
				requesting = false;
				// Granted after a pause or a hidden tab: let go at once.
				if (!wanted()) {
					granted.release().catch(() => {});
					return;
				}
				sentinel = granted;
				granted.addEventListener("release", () => {
					if (sentinel === granted) sentinel = undefined;
				});
			},
			() => {
				requesting = false;
			},
		);
	};

	const sync = () => {
		if (wanted()) hold();
		else letGo();
	};

	const stops = [
		engine.on("play", sync),
		engine.on("pause", sync),
		engine.on("end", sync),
	];
	view.addEventListener("visibilitychange", sync);
	sync();
	return () => {
		stopped = true;
		for (const stop of stops) stop();
		view.removeEventListener("visibilitychange", sync);
		letGo();
	};
}
