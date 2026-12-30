<script lang="ts">
import type { AiKind, AiUsage } from "@speeedy/contracts";
import { m } from "#lib/paraglide/messages.js";
import { resetDate } from "../ai/client.ts";

let {
	usage,
	dated = true,
	kind,
}: { usage: AiUsage | undefined; dated?: boolean; kind: AiKind } = $props();
const date = $derived(usage ? resetDate(usage.resetsAt) : undefined);
</script>

{#if usage && usage.limit > 0}
	<p class="caption text-ink-2" data-testid="{kind}-usage">
		{dated && date
			? m.quiz_usage_reset({ used: usage.used, limit: usage.limit, date })
			: m.quiz_usage({ used: usage.used, limit: usage.limit })}
	</p>
{/if}
