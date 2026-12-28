<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import "./cards.css";
import { wordCount } from "./recent.ts";
import { SAMPLES, type Sample } from "./samples.ts";

// What an empty Library offers to read: the documents that ship with the app.
let { onread }: { onread: (sample: Sample) => void } = $props();
</script>

<ul class="recent-cards">
	{#each SAMPLES as sample (sample.id)}
		<li class="recent-card">
			<div>
				<h4>{sample.title}</h4>
				<p class="recent-meta">
					<span>{m.library_card_sample()}</span>
					<span>{m.library_card_words({ count: wordCount(sample.document).toLocaleString() })}</span>
				</p>
			</div>
			<div class="recent-bar" aria-hidden="true"></div>
			<div class="recent-foot">
				<button
					type="button"
					class="recent-resume"
					aria-label={m.library_sample_read({ title: sample.title })}
					onclick={() => onread(sample)}>{m.library_sample_button()}</button
				>
			</div>
		</li>
	{/each}
</ul>

<style>
	h4 {
		margin: 0;
		font-size: var(--type-label);
		font-weight: 700;
		line-height: 1.3;
	}
</style>
