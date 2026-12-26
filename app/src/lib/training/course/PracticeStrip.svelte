<script lang="ts">
import { onDestroy } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import type { PracticeHandoff } from "#lib/reader/handoff.ts";
import { goto } from "$app/navigation";
import { finishLesson } from "./finish.ts";

/** `wpm` is undefined in a Reading Mode that has no speed setting, such as Listen. */
let {
	practice,
	wpm,
}: { practice: PracticeHandoff["practice"]; wpm: number | undefined } =
	$props();
let saving = $state(false);
let failed = $state(false);
/** The speed the first part ended at, once a Lesson with a second part is past it. */
let first = $state.raw<{ wpm: number | undefined }>();
let gone = false;
onDestroy(() => {
	gone = true;
});
const second = $derived(practice.second !== undefined && first !== undefined);
const next = $derived(practice.second !== undefined && !second);

async function done() {
	if (saving) return;
	saving = true;
	failed = false;
	const { lesson } = practice;
	// Numbers only: how fast each part went, never the text or its Library entry.
	const scores: Record<string, number> = {};
	if (practice.visitSpeed) {
		if (first?.wpm !== undefined) scores.skimWpm = first.wpm;
		if (wpm !== undefined) scores.readWpm = wpm;
	}
	try {
		await finishLesson(lesson, scores);
	} catch {
		failed = true;
		saving = false;
		return;
	}
	if (!gone) {
		await goto(localizeHref(`/training/course/${lesson}`), {
			replaceState: true,
			state: { finishedLesson: lesson, ...scores },
		});
	}
}
</script>

<div class="flex items-center justify-center gap-s-2">
	<p class="label max-w-[52ch] text-ink-2" id="practice-prompt" aria-live="polite">{second ? practice.second : practice.prompt}</p>
	<!-- One button for both parts, so focus stays on it when the second begins. -->
	<button type="button" class="segment border-2 border-ink" aria-describedby="practice-prompt"
		disabled={saving} onclick={next ? () => (first = { wpm }) : done}>{next ? m.lesson_5_next() : m.course_done()}</button>
</div>
{#if failed}
	<p class="label text-center" role="alert">{m.library_error_storage()}</p>
{/if}
