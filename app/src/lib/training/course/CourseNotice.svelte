<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { visitContext } from "#lib/visit.ts";
import type { CoursePlan } from "./plan.svelte.ts";

let { plan }: { plan: CoursePlan } = $props();
</script>

<div aria-live="polite" class="label">
	{#if plan.access === null}
		{m.course_connect()}
		<button type="button" class="min-h-11 underline" onclick={() => plan.check()}>{m.theme_retry()}</button>
	{:else if plan.access === false}
		{m.course_plus()}
		{#if visitContext().surface === "twa"}
			{m.plus_web_only()}
		{:else}
			<a class="inline-flex min-h-11 items-center underline" href={localizeHref("/plus")}>{m.support_plus_link()}</a>
		{/if}
	{/if}
</div>
