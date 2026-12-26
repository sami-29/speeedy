<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { handOff } from "#lib/reader/handoff.ts";
import { trackEvent } from "#lib/telemetry.ts";
import { goto } from "$app/navigation";
import { practiceText, type ReaderPractice } from "./practice.ts";

let { lesson, practice }: { lesson: number; practice: ReaderPractice } =
	$props();

function start() {
	handOff(practiceText(lesson, practice.passage, practice.prompt()));
	trackEvent("lesson_started", { lesson });
	void goto(localizeHref("/reader"));
}
</script>

<button type="button" class="button-primary" onclick={start}>{m.lesson_open_reader()}</button>
