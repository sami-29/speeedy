<script lang="ts">
import { onDestroy } from "svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import type { PracticeHandoff } from "#lib/reader/handoff.ts";
import { goto } from "$app/navigation";
import { finishLesson } from "./finish.ts";

let { practice }: { practice: PracticeHandoff["practice"] } = $props();
let saving = $state(false);
let failed = $state(false);
let gone = false;
onDestroy(() => {
	gone = true;
});

async function done() {
	if (saving) return;
	saving = true;
	failed = false;
	const { lesson } = practice;
	try {
		await finishLesson(lesson);
	} catch {
		failed = true;
		saving = false;
		return;
	}
	if (!gone) {
		await goto(localizeHref(`/training/course/${lesson}`), {
			replaceState: true,
			state: { finishedLesson: lesson },
		});
	}
}
</script>

<div class="flex items-center justify-center gap-s-2">
	<p class="label max-w-[52ch] text-ink-2" id="practice-prompt">{practice.prompt}</p>
	<button type="button" class="segment border-2 border-ink" aria-describedby="practice-prompt"
		disabled={saving} onclick={done}>{m.course_done()}</button>
</div>
{#if failed}
	<p class="label text-center" role="alert">{m.library_error_storage()}</p>
{/if}
