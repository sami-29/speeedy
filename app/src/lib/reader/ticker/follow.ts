import type { Clock, Engine } from "@speeedy/engine";

export function followClock(
	_engine: Pick<Engine, "on" | "index" | "progress" | "playing">,
	_clock: Pick<Clock, "onTick">,
	_draw: (index: number, progress: number) => void,
	_options: { still?: boolean } = {},
): () => void {
	return () => {};
}
