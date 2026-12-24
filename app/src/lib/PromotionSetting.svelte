<script lang="ts">
import { readPlusStatus } from "@speeedy/contracts";
import { onMount } from "svelte";
import { projects } from "#lib/house-projects.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import {
	setShowPromotions,
	showPromotions,
} from "#lib/promotion-preference.ts";
import { visitContext } from "#lib/visit.ts";

let plus = $state<boolean | null>(null);

onMount(async () => {
	if (!projects.length || visitContext().surface === "twa") return;
	plus = await readPlusStatus(fetch);
});
</script>

{#if plus !== null}
	<label class="choice label mt-s-1" class:locked={!plus}>
		<input
			class="size-6"
			type="checkbox"
			disabled={!plus}
			checked={!plus || $showPromotions}
			onchange={(event) => setShowPromotions(event.currentTarget.checked)}
		/>
		{m.promotion_setting()}
	</label>
	{#if !plus}
		<p class="caption pl-8 text-ink-2">{m.nav_plus()} · <a class="underline" href={localizeHref("/plus")}>{m.support_plus_link()}</a></p>
	{/if}
{/if}

<style>
	.locked, .locked input {
		cursor: default;
	}
</style>
