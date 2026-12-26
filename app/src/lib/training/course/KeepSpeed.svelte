<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { keepSpeed, savedSpeed } from "./keep-speed.ts";

let { wpm }: { wpm: number } = $props();
// Read once when the Lesson page opens: the reader's own speed, as it was saved.
const saved = savedSpeed();
let kept = $state(false);
let failed = $state(false);

async function keep() {
	failed = false;
	try {
		await keepSpeed(wpm);
		kept = true;
	} catch {
		failed = true;
	}
}
</script>

{#if kept}
	<p class="mt-s-2 max-w-[60ch]" role="status">{m.lesson_5_kept({ wpm })}</p>
{:else if saved !== wpm}
	<div class="mt-s-2 flex max-w-[60ch] flex-wrap items-center gap-s-2">
		<p>{m.lesson_5_keep_ask({ saved, wpm })}</p>
		<button type="button" class="segment border-2 border-ink" onclick={keep}>{m.lesson_5_keep({ wpm })}</button>
	</div>
	{#if failed}
		<p class="label" role="alert">{m.lesson_5_keep_failed()}</p>
	{/if}
{/if}
