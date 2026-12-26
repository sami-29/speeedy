import { onMount } from "svelte";
import { library } from "#lib/library/instance.ts";
import type { TrainingResult } from "#lib/library/store.ts";
import { m } from "#lib/paraglide/messages.js";
import { onSync } from "#lib/sync/events.ts";
import { courseProgress } from "./course/progress.ts";

/** Training and the Course both reflect results that arrive while the page is open. */
export function trainingHistory() {
	let results = $state.raw<TrainingResult[]>();
	let error = $state("");
	async function refresh() {
		try {
			results = await library().trainingResults();
			error = "";
		} catch {
			results = undefined;
			error = m.library_error_storage();
		}
	}
	onMount(() => {
		void refresh();
		return onSync((event) => {
			if (
				event.kind === "outcome" &&
				event.outcome.status === "synced" &&
				event.outcome.writes > 0
			)
				void refresh();
		});
	});
	// Undefined until the results load, so no page names a next Lesson before it knows.
	const progress = $derived(results && courseProgress(results));
	return {
		get results() {
			return results;
		},
		get error() {
			return error;
		},
		get progress() {
			return progress;
		},
	};
}
