import type { AudioSystem } from "./system.ts";

/** What sounds when it is clicked, by pointer or by keyboard. */
const PRESSED = [
	"button",
	"a[href]",
	"summary",
	"[role='button']",
	"[role='switch']",
	"input[type='button']",
	"input[type='submit']",
	"input[type='reset']",
	"input[type='file']",
].join();
/** What sounds once it has changed, so a sound switch already shows its new choice. */
const CHANGED = "input[type='checkbox'], input[type='radio']";
/** A control with a sound of its own, or none: the speaker button, a preview. */
const QUIET = "[data-sound='none']";

/**
 * Play an Interface Sound for every button, link and switch the reader presses anywhere on
 * the page. Only the reader's own presses sound, never a click the page made itself.
 * Returns a function that stops listening.
 */
export function attachInterfaceSounds(
	page: Window,
	audio: Pick<AudioSystem, "press">,
): () => void {
	const target = (event: Event, selector: string) => {
		if (!event.isTrusted || !(event.target instanceof Element)) return;
		const control = event.target.closest(selector);
		return control?.closest(QUIET) ? undefined : (control ?? undefined);
	};
	// Heard on the way down, so a handler that stops the click does not silence it.
	const onClick = (event: Event) => {
		const control = target(event, PRESSED);
		if (!control || control.getAttribute("aria-disabled") === "true") return;
		if (control.matches("[role='switch']")) audio.press("toggle");
		else if (control.matches("a[href], .button-primary")) audio.press("link");
		else audio.press("button");
	};
	const onChange = (event: Event) => {
		if (target(event, CHANGED)) audio.press("toggle");
	};
	page.addEventListener("click", onClick, { capture: true });
	page.addEventListener("change", onChange);
	return () => {
		page.removeEventListener("click", onClick, { capture: true });
		page.removeEventListener("change", onChange);
	};
}
