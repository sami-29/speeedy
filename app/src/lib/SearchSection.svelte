<script lang="ts">
import type { Snippet } from "svelte";

// One titled section of a search page: a heavy rule, the heading, and the text under it. Text
// stays within a readable line length.
let { title, children }: { title: string; children: Snippet } = $props();
</script>

<section class="page-column pb-s-4">
	<h2 class="title rule-heavy pt-s-4">{title}</h2>
	<div class="max-w-[60ch] space-y-s-2">
		{@render children()}
	</div>
</section>
