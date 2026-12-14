<script lang="ts">
import { onMount } from "svelte";
import { onSync } from "./events.ts";
import FirstSyncQuestion from "./FirstSyncQuestion.svelte";
import SyncConsent from "./SyncConsent.svelte";
import { saveConsent } from "./transport.ts";

// The screens Sync asks through, over any app page: the consent screen while the Account has
// not answered it, and First sync's question when a pass needs it.

let consent = $state(false);
let question = $state<{ documents: number; otherAccount: boolean }>();

onMount(() =>
	onSync((event) => {
		if (event.kind === "gate") consent = event.gate === "ask";
		if (event.kind === "question")
			question = {
				documents: event.documents,
				otherAccount: event.otherAccount,
			};
	}),
);

const sync = () => import("./instance.ts");

async function answerConsent(given: "on" | "off"): Promise<boolean> {
	if (!(await saveConsent(fetch, given))) return false;
	// Read the gate again: with "on" Sync starts, and First sync may ask its question.
	if (given === "on") void sync().then(({ restartSync }) => restartSync());
	return true;
}
</script>

{#if consent}
	<SyncConsent onanswer={answerConsent} onclose={() => (consent = false)} />
{:else if question !== undefined}
	<FirstSyncQuestion
		documents={question.documents}
		keepFirst={question.otherAccount}
		onanswer={(answer) => void sync().then(({ answerFirstSync }) => answerFirstSync(answer))}
		onclose={() => (question = undefined)}
	/>
{/if}
