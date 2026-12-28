<script lang="ts">
import { onMount, tick } from "svelte";
import { hasUnseenChangelog, readChangelogSeen } from "#lib/changelog-badge.ts";
import { formatStorageEstimate } from "#lib/diagnostics.ts";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { theme } from "#lib/theme.svelte.ts";
import { APP_VERSION, CHANGELOG_STAMP } from "#lib/version.ts";

let unseen = $state(false);
let storageText = $state<string | null>(null);
let voices = $state<number | null>(null);
let copied = $state(false);
let panel: HTMLDivElement;

function browserStorage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

onMount(() => {
	unseen = hasUnseenChangelog(
		CHANGELOG_STAMP,
		readChangelogSeen(browserStorage()),
	);
});

function handleClick(event: MouseEvent) {
	if (!event.shiftKey) return;
	event.preventDefault();
	void openDiagnostics();
}

function handleKeydown(event: KeyboardEvent) {
	if (event.key !== "Enter" || !event.shiftKey) return;
	event.preventDefault();
	void openDiagnostics();
}

async function openDiagnostics() {
	storageText = await readStorageEstimate();
	voices = readVoiceCount();
	copied = false;
	await tick();
	panel?.showPopover();
}

async function readStorageEstimate(): Promise<string | null> {
	try {
		if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
			return null;
		}
		return formatStorageEstimate(await navigator.storage.estimate());
	} catch {
		return null;
	}
}

function readVoiceCount(): number | null {
	try {
		if (
			typeof window === "undefined" ||
			typeof window.speechSynthesis?.getVoices !== "function"
		) {
			return null;
		}
		return window.speechSynthesis.getVoices().length;
	} catch {
		return null;
	}
}

const storageValue = () => storageText ?? m.version_diagnostics_unavailable();
const voicesValue = () =>
	voices === null ? m.version_diagnostics_unavailable() : String(voices);

function summary(): string {
	return [
		m.version_diagnostics_version({ version: APP_VERSION }),
		m.version_diagnostics_theme({
			theme: theme.family,
			scheme: theme.scheme,
		}),
		m.version_diagnostics_storage({ value: storageValue() }),
		m.version_diagnostics_voices({ count: voicesValue() }),
	].join("\n");
}

async function copy() {
	try {
		await navigator.clipboard.writeText(summary());
		copied = true;
	} catch {
		copied = false;
	}
}

function closePanel() {
	panel?.hidePopover();
}
</script>

<span class="version">
	<a
		href={localizeHref("/changelog")}
		class="underline"
		onclick={handleClick}
		onkeydown={handleKeydown}
		title={m.version_diagnostics_hint()}
		data-testid="version-link">v{APP_VERSION}</a
	>
	{#if unseen}
		<span class="new" data-testid="changelog-new">{m.version_new()}</span>
	{/if}
</span>

<div
	bind:this={panel}
	popover="auto"
	role="dialog"
	aria-label={m.version_diagnostics_title()}
	class="diagnostics"
	data-testid="diagnostics"
>
	<div class="grid gap-s-1">
		<p class="label">{m.version_diagnostics_title()}</p>
		<ul class="caption">
			<li>{m.version_diagnostics_version({ version: APP_VERSION })}</li>
			<li>
				{m.version_diagnostics_theme({
					theme: theme.family,
					scheme: theme.scheme,
				})}
			</li>
			<li>{m.version_diagnostics_storage({ value: storageValue() })}</li>
			<li>{m.version_diagnostics_voices({ count: voicesValue() })}</li>
		</ul>
		<div class="actions">
			<button type="button" class="segment border-2 border-ink" onclick={copy}>
				{copied ? m.version_diagnostics_copied() : m.version_diagnostics_copy()}
			</button>
			<button type="button" class="segment border-2 border-ink" onclick={closePanel}>
				{m.version_diagnostics_close()}
			</button>
		</div>
	</div>
</div>

<style>
	.version {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
	}

	.new {
		display: inline-block;
		padding: 1px 6px;
		border: 1px solid var(--color-ink);
		border-radius: min(var(--radius-control), 4px);
		font-size: var(--type-caption);
		font-weight: 650;
		line-height: 1.4;
		text-decoration: none;
	}

	/* A popover sits in the top layer: flat panel above the footer, inside the gutters. */
	.diagnostics {
		inset: auto;
		right: var(--spacing-gutter);
		bottom: 4rem;
		width: max-content;
		max-width: calc(100vw - 2 * var(--spacing-gutter));
		margin: 0;
		padding: var(--spacing-s-2);
		border: 2px solid var(--color-ink);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
	}

	.diagnostics ul {
		display: grid;
		gap: 0.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--spacing-s-1);
		margin-top: var(--spacing-s-1);
	}
</style>
