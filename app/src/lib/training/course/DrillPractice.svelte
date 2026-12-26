<script lang="ts">
import { formatNumber } from "@speeedy/engine";
import { onMount, tick } from "svelte";
import { deviceStorage } from "#lib/device-storage.ts";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import { loadReaderSettings } from "#lib/reader/prefs.ts";
import type { DrillResult } from "../drills/controller.ts";
import type { DrillKind } from "../drills/pacing.ts";
import PacedDrill from "../PacedDrill.svelte";
import { remainingPassages, sprintStep, startSpeed } from "./drills.ts";
import { courseProgress } from "./progress.ts";

let {
	drill,
	start,
	finish,
}: {
	drill: DrillKind;
	start: () => void;
	finish: (scores: Record<string, number>) => Promise<void>;
} = $props();

let wpm = $state<number>();
let baseline: number | undefined;
let first = $state.raw<{ passage: string; wpm: number; correct: number }>();
let summary = $state<HTMLElement>();
let error = $state("");
let started = false;

// Keep the same comparison even if Sync brings in another result mid-Lesson.
onMount(async () => {
	try {
		const history = courseProgress(await library().trainingResults());
		const initial = history.latest.get(1)?.scores;
		baseline = initial?.comprehension;
		wpm = startSpeed(
			drill,
			loadReaderSettings(deviceStorage()).wpm,
			initial?.wpm,
		);
	} catch {
		error = m.library_error_storage();
	}
});

function begin() {
	if (!started) start();
	started = true;
}

async function complete(result: DrillResult, passage: string) {
	const scores = { wpm: result.wpm, comprehension: result.comprehension };
	if (drill === "chunk-width") {
		await finish(baseline === undefined ? scores : { ...scores, baseline });
		return;
	}
	const step = sprintStep(result, first?.wpm);
	if ("next" in step) {
		first = { passage, wpm: result.wpm, correct: result.correct };
		wpm = step.next;
		await tick();
		summary?.focus();
	} else {
		await finish({ ...scores, ...step });
	}
}
</script>

{#if error}
	<p role="alert" class="label text-red-ink">{error}</p>
{:else if wpm !== undefined}
	{#key first}
		{#if first}
			<p class="lead mb-s-2" tabindex="-1" bind:this={summary}>
				{m.lesson_3_next({correct: first.correct, wpm: formatNumber(first.wpm)})}
			</p>
		{/if}
		<PacedDrill {drill} practice={{
			settings: { wpm, chunkWidth: 2, ramp: false },
			passages: remainingPassages(first?.passage),
			start: begin,
			finish: complete,
		}} />
	{/key}
{/if}
