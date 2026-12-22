import type { Engine } from "@speeedy/engine";

/** The page whose visibility is watched. */
export type VisibilityPage = {
	document: EventTarget & { readonly visibilityState: string };
};

/**
 * Pauses the Engine whenever the tab is hidden, and leaves it paused when the tab comes
 * back, so the reader presses Play from the text they last saw. A tab that is already
 * hidden pauses at once. When an Engine that was playing is paused this way, `onpause` is
 * called, so the shell can tell the reader it was the tab switch that stopped them.
 * Returns a function that stops watching.
 */
export function pauseWhenHidden(
	engine: Pick<Engine, "pause"> & { readonly playing?: boolean },
	page: VisibilityPage,
	onpause?: () => void,
): () => void {
	const check = () => {
		if (page.document.visibilityState !== "hidden") return;
		const wasPlaying = engine.playing ?? true;
		engine.pause();
		if (wasPlaying) onpause?.();
	};
	page.document.addEventListener("visibilitychange", check);
	check();
	return () => {
		page.document.removeEventListener("visibilitychange", check);
	};
}
