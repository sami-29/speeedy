<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import type { BenchmarkQuestion } from "./benchmark/passages.ts";

// The comprehension check every drill ends with: the questions, how many are answered, and
// the button that scores them once all are.
let {
	testid,
	questions,
	answers,
	onchoose,
	onsubmit,
}: {
	/** The stem of the test ids: the Benchmark's own, or the drills'. */
	testid: string;
	questions: readonly BenchmarkQuestion[];
	answers: readonly (number | null)[];
	onchoose: (question: number, option: number) => void;
	onsubmit: () => void;
} = $props();

const answered = $derived(answers.filter((each) => each !== null).length);
const complete = $derived(
	questions.length > 0 && answered === questions.length,
);
</script>

<p class="caption mt-s-1 text-ink-2" data-testid="{testid}-progress" aria-live="polite">
	{m.benchmark_quiz_progress({ answered, total: questions.length })}
</p>
<form
	class="mt-s-3 grid gap-s-4"
	onsubmit={(event) => {
		event.preventDefault();
		onsubmit();
	}}
>
	{#each questions as question, q (question.q)}
		<fieldset class="grid gap-s-1" data-testid="{testid}-question">
			<legend class="label mb-s-1">
				<span class="text-ink-2">{q + 1}.</span>
				{question.q}
			</legend>
			{#each question.options as option, o (option)}
				<label class="option">
					<input
						type="radio"
						name="question-{q}"
						value={o}
						checked={answers[q] === o}
						onchange={() => onchoose(q, o)}
					/>
					<span>{option}</span>
				</label>
			{/each}
		</fieldset>
	{/each}
	<div class="grid justify-items-start gap-s-1">
		<button type="submit" class="button-primary" data-testid="{testid}-submit" disabled={!complete}>
			{m.benchmark_submit()}
		</button>
		{#if !complete}
			<p class="caption text-ink-2">{m.benchmark_submit_hint()}</p>
		{/if}
	</div>
</form>

<style>
	/* An answer is a bordered row; the checked one fills like a pressed segment. */
	.option {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-1);
		min-height: 44px;
		padding: var(--spacing-s-1) var(--spacing-s-2);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		cursor: pointer;
	}

	.option:hover {
		background: var(--color-paper-2);
	}

	.option:has(input:checked) {
		background: var(--color-pressed);
		color: var(--color-on-pressed);
	}

	.option:has(input:focus-visible) {
		outline: 3px solid var(--color-ink);
		outline-offset: 2px;
	}

	.option input {
		flex: none;
		width: 1.25rem;
		height: 1.25rem;
		accent-color: currentColor;
	}
</style>
