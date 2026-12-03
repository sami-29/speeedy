<script lang="ts">
import type { Document } from "@speeedy/contracts";
import type { Clock, Engine } from "@speeedy/engine";
import { DEFAULT_DISPLAY_SETTINGS } from "#lib/reader/display/settings.ts";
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

// A little under the reader's size: the box is a part of a page, not the whole window.
const aids = { ...DEFAULT_DISPLAY_SETTINGS, textSize: 70 };
</script>

<div class="screen" aria-hidden="true">
	<RsvpView {engine} {doc} {clock} {aids} {testPrefix} autoplay={false} />
</div>

<style>
	.screen {
		display: flex;
		height: 9rem;
	}

	.screen :global(.stage) {
		min-height: 0;
	}
</style>
