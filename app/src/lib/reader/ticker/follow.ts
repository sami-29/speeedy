import type { Clock, Engine } from "@speeedy/engine";

/**
 * Tells `draw` where the Engine is: its Frame and how far through it, at once, on every new
 * Frame and seek, and on each tick of the Engine's Clock while it plays. Nothing here keeps
 * time of its own, so the speed and every pacing rule move the line as they time the Frames.
 * With `still` (reduced motion) the line only steps from Frame to Frame. Returns a function
 * that stops.
 */
export function followClock(
	engine: Pick<Engine, "on" | "index" | "progress" | "playing">,
	clock: Pick<Clock, "onTick">,
	draw: (index: number, progress: number) => void,
	{ still = false }: { still?: boolean } = {},
): () => void {
	const show = () => draw(engine.index, still ? 0 : engine.progress);
	let ticking: (() => void) | undefined;
	const rest = () => {
		ticking?.();
		ticking = undefined;
	};
	const move = () => {
		if (!still) ticking ??= clock.onTick(show);
	};
	const halt = () => {
		rest();
		show();
	};
	const stops = [
		engine.on("play", move),
		engine.on("pause", halt),
		engine.on("end", halt),
		engine.on("frameShown", show),
		engine.on("seek", show),
	];
	show();
	if (engine.playing) move();
	return () => {
		rest();
		for (const stop of stops) stop();
	};
}
