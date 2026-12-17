<script lang="ts">
import { DOCUMENT_FORMAT_VERSION } from "@speeedy/contracts";
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import DocumentEditForm from "./DocumentEditForm.svelte";
import "./cards.css";
import { cardAction } from "./recent.ts";
import type { DocumentMeta } from "./store.ts";

// The reader's documents as 1.x's Recent cards: the title, how far they got, and one tap
// back to the saved Position.
let {
	docs,
	words,
	editing,
	onread,
	onedit,
	ondelete,
	onsaved,
}: {
	docs: readonly DocumentMeta[];
	/** Word counts by document id, filled in as they are counted. */
	words: Readonly<Record<string, number>>;
	/** The document whose form is open. */
	editing: string | undefined;
	onread: (doc: DocumentMeta) => void;
	/** Open a document's form, or close it with `undefined`. */
	onedit: (id: string | undefined) => void;
	ondelete: (doc: DocumentMeta) => void;
	onsaved: () => Promise<void>;
} = $props();

const day = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
});

function actionLabel(progress: number): string {
	const action = cardAction(progress);
	if (action.kind === "start") return m.library_card_start();
	if (action.kind === "again") return m.library_card_again();
	return m.library_card_resume({ percent: action.percent });
}
</script>

<ul class="recent-cards">
	{#each docs as doc (doc.id)}
		{@const label = actionLabel(doc.progress)}
		<li class="recent-card" data-testid="recent-card" data-doc={doc.id}>
			<div>
				<h3>{doc.title}</h3>
				<p class="recent-meta">
					<span>{day.format(doc.lastReadAt ?? doc.createdAt)}</span>
					{#if words[doc.id] !== undefined}
						<span>{m.library_card_words({ count: (words[doc.id] ?? 0).toLocaleString() })}</span>
					{/if}
					{#if doc.source === "demo"}<span>{m.library_card_sample()}</span>{/if}
				</p>
			</div>
			{#if doc.textGone}
				<!-- The account lost its text before it arrived here (ticket 56). -->
				<p class="recent-meta">{m.library_text_gone()}</p>
			{:else if doc.newerFormat !== undefined && doc.newerFormat > DOCUMENT_FORMAT_VERSION}
				<p class="recent-meta">{m.reader_update_to_open()}</p>
			{:else if doc.awaitingText}
				<!-- Its text is still on its way from the account (ticket 55). -->
				<p class="recent-meta">{m.library_not_downloaded()}</p>
			{:else}
				<div class="recent-bar" aria-hidden="true">
					<div style:width="{Math.round(doc.progress * 100)}%"></div>
				</div>
			{/if}
			{#if editing === doc.id}
				<DocumentEditForm
					{doc}
					onsaved={async () => {
						onedit(undefined);
						await onsaved();
					}}
					oncancel={() => onedit(undefined)}
				/>
			{/if}
			<div class="recent-foot">
				<button
					type="button"
					class="recent-resume"
					aria-label={m.library_card_action({ action: label, title: doc.title })}
					onclick={() => onread(doc)}>{label}</button
				>
				<span class="recent-tools">
					<button
						type="button"
						class="recent-tool"
						aria-label={m.library_edit_label({ title: doc.title })}
						aria-expanded={editing === doc.id}
						onclick={() => onedit(editing === doc.id ? undefined : doc.id)}
					>
						<Icon name="edit" size={18} />
					</button>
					<button
						type="button"
						class="recent-tool"
						aria-label={m.library_delete_label({ title: doc.title })}
						onclick={() => ondelete(doc)}
					>
						<Icon name="trash" size={18} />
					</button>
				</span>
			</div>
		</li>
	{/each}
</ul>
