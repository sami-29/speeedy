import { tick } from "svelte";

/** Whether the keyboard is in a view: only then does a replaced button hand its focus on. */
export function holdsFocus(root: HTMLElement | undefined): boolean {
	return root?.contains(document.activeElement) ?? false;
}

/** After the view updates, focus `target` if the view held the keyboard before. */
export async function moveFocus(
	held: boolean,
	target: () => HTMLElement | undefined,
): Promise<void> {
	await tick();
	if (held) target()?.focus();
}
