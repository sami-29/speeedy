<script lang="ts">
import { onMount } from "svelte";
import { library } from "#lib/library/instance.ts";
import { m } from "#lib/paraglide/messages.js";
import BenchmarkTest from "../BenchmarkTest.svelte";
import { unusedPassages } from "./progress.ts";

let {
	lesson,
	practice,
	start,
	finish,
}: {
	lesson: number;
	practice: { passages: readonly number[]; rotate?: boolean };
	start: () => void;
	finish: (scores: Record<string, number>) => Promise<void>;
} = $props();

// A repeat draws the passage the last saved result didn't use, so it reads saved results first.
let unused = $state.raw<readonly number[]>();
let error = $state("");
const passages = $derived(practice.rotate ? unused : practice.passages);

onMount(async () => {
	if (!practice.rotate) return;
	try {
		unused = unusedPassages(
			await library().trainingResults(),
			lesson,
			practice.passages,
		);
	} catch {
		error = m.library_error_storage();
	}
});
</script>

{#if error}
	<p role="alert" class="label text-red-ink">{error}</p>
{:else if passages}
	<BenchmarkTest practice={{
		passages,
		start,
		finish: ({ wpm, comprehension }, passage) => finish({ wpm, comprehension, passage }),
	}} />
{/if}
