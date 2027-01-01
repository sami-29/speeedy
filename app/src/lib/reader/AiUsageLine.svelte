<script lang="ts">
import type { AiKind, AiUsage } from "@speeedy/contracts";
import { m } from "#lib/paraglide/messages.js";
import { resetDate, resetTime } from "../ai/client.ts";

let {
	usage,
	dated = true,
	kind,
}: { usage: AiUsage | undefined; dated?: boolean; kind: AiKind } = $props();
const left = $derived(usage ? Math.max(0, usage.limit - usage.used) : 0);
const date = $derived(
	usage?.period === "month" ? resetDate(usage.resetsAt) : undefined,
);
const time = $derived(
	usage?.period === "day" ? resetTime(usage.resetsAt) : undefined,
);
</script>

{#if usage && usage.limit > 0}
	<p class="caption text-ink-2" data-testid="{kind}-usage">
		{#if usage.period === "day"}
			{dated && time
				? m.quiz_usage_day_reset({ left, limit: usage.limit, time })
				: m.quiz_usage_day({ left, limit: usage.limit })}
		{:else}
			{dated && date
				? m.quiz_usage_reset({ left, limit: usage.limit, date })
				: m.quiz_usage({ left, limit: usage.limit })}
		{/if}
	</p>
{/if}
