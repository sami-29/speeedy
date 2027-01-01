import { deviceStorage } from "#lib/device-storage.ts";
import { appFlags } from "#lib/telemetry.ts";
import { loadAiHidden } from "./prefs.ts";

/**
 * Whether Quiz me and Catch me up are switched on, by the `quiz_me` and `catch_up` flags.
 * Both are off until the flags arrive, and stay off when they never do: nothing waits for
 * them. A view that a late answer could change under the reader's pointer reads this once,
 * when it opens, so a feature can only appear the next time that view opens.
 */
export const aiFeatures = $state({ quiz: false, catchUp: false });

/** Outside the reader, respect the same device preference when a page opens. */
export function showQuiz(): boolean {
	return aiFeatures.quiz && !loadAiHidden(deviceStorage());
}

let asked = false;

/** Asks for the flags once per page load. Safe to call from every view that needs them. */
export function loadAiFeatures(): void {
	if (asked) return;
	asked = true;
	void appFlags()
		.then((flags) => {
			aiFeatures.quiz = flags.variant("quiz_me") === "on";
			aiFeatures.catchUp = flags.variant("catch_up") === "on";
		})
		.catch(() => {
			// No flags: both stay off.
		});
}
