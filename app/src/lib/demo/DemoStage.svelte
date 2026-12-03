<script lang="ts">
import type { Document } from "@speeedy/contracts";
import type { Clock, Engine } from "@speeedy/engine";
import RsvpView from "#lib/reader/RsvpView.svelte";

// The centred reader's word, in the Speeedy look, on a public page: the pivot letter on the
// centre line between its two ticks, drawn by the reader's own view. It is a picture of the
// reader, so screen readers skip it, and it makes no sound.
let {
	engine,
	doc,
	clock,
	testPrefix,
}: { engine: Engine; doc: Document; clock: Clock; testPrefix: string } =
	$props();
</script>

<div class="screen" aria-hidden="true">
	<RsvpView {engine} {doc} {clock} {testPrefix} autoplay={false} />
</div>

<style>
	.screen {
		display: flex;
		height: 9rem;
	}

	.screen :global(.stage) {
		min-height: 0;
	}

	/* The reader sizes its word to the window; this box is a part of a page, so the word is
	   one size on a phone and a desk. A long word still shrinks to fit. */
	.screen :global(.stage .word) {
		font-size: calc(2.75rem * var(--word-scale, 1) * var(--fit, 1));
	}
</style>
