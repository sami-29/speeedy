import type { TintSettings } from "./settings.ts";

/**
 * Put the tint on the root, where tint.css reads it: which colour, and how strong. Returns
 * what takes it off again, so no other page keeps it.
 */
export function applyTint(
	root: HTMLElement,
	{ tint, tintIntensity }: TintSettings,
): () => void {
	const remove = () => {
		delete root.dataset.tint;
		root.style.removeProperty("--tint-intensity");
	};
	if (tint === "none") remove();
	else {
		root.dataset.tint = tint;
		root.style.setProperty("--tint-intensity", String(tintIntensity));
	}
	return remove;
}
