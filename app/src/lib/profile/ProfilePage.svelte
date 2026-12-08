<script lang="ts">
import { onMount, type Snippet, tick } from "svelte";
import { audio } from "#lib/audio/instance.ts";
import Icon from "#lib/Icon.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { describe, seriesName } from "./catalog.ts";
import Dial from "./Dial.svelte";
import FocusMark from "./FocusMark.svelte";
import { photoFromFile } from "./photo.ts";
import { MAX_NAME_LENGTH } from "./prefs.ts";
import { profile } from "./state.svelte.ts";
import { earned, nextUp, stillAhead } from "./view.ts";

// What /account shows between the reader's name and the achievements: the Account section.
let { children }: { children?: Snippet } = $props();

// What is New on this visit: worked out once the achievements are in, before the visit is
// remembered, so the marks stay for as long as the reader looks.
let fresh = $state.raw<ReadonlySet<string>>(new Set());
let editing = $state(false);
let draft = $state("");
let picked = $state("");
let photoFailed = $state(false);

const sound = audio();
let chime = $state(sound.prefs.chimeOnUnlock);

onMount(() => {
	profile.reload();
	void profile.refresh().then(() => {
		fresh = new Set(profile.newIds);
		profile.markOpened();
	});
	chime = sound.prefs.chimeOnUnlock;
	return sound.subscribe(() => {
		chime = sound.prefs.chimeOnUnlock;
	});
});

const all = $derived(profile.achievements.map(describe));
const next = $derived(nextUp(all).map(describe));
const shelf = $derived(earned(all).map(describe));
const ahead = $derived(
	stillAhead(all, next).map((group) => ({
		...group,
		items: group.items.map(describe),
	})),
);
const chosen = $derived(shelf.find((each) => each.id === picked));

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateOf = (at: number | undefined) =>
	at === undefined ? "" : dates.format(at);

const since = $derived(
	profile.since === undefined
		? m.profile_since_today()
		: m.profile_since({ date: dateOf(profile.since) }),
);

async function startEdit() {
	draft = profile.prefs.name;
	editing = true;
	await tick();
	document.getElementById("profile-name")?.focus();
}

async function saveName(event: SubmitEvent) {
	event.preventDefault();
	profile.setName(draft);
	editing = false;
	await tick();
	document.getElementById("profile-name-edit")?.focus();
}

async function choosePhoto(event: Event & { currentTarget: HTMLInputElement }) {
	const input = event.currentTarget;
	const file = input.files?.[0];
	input.value = "";
	if (!file) return;
	try {
		profile.setPhoto(await photoFromFile(file));
		photoFailed = false;
	} catch {
		photoFailed = true;
	}
}

function pick(id: string) {
	picked = picked === id ? "" : id;
}
</script>

<svelte:head>
	<title>{m.profile_title()} - {m.site_name()}</title>
</svelte:head>

<div class="profile">
	<section class="identity" aria-label={m.profile_you()}>
		<div class="avatar" class:blank={!profile.prefs.photo && !profile.initials}>
			{#if profile.prefs.photo}
				<img src={profile.prefs.photo} alt="" />
			{:else if profile.initials}
				<span aria-hidden="true">{profile.initials}</span>
			{:else}
				<FocusMark size={72} />
			{/if}
		</div>
		<div class="who">
			{#if editing}
				<h1 class="sr-only">{profile.prefs.name || m.profile_title()}</h1>
				<form class="name-form" onsubmit={saveName}>
					<label class="sr-only" for="profile-name">{m.profile_name_label()}</label>
					<input
						id="profile-name"
						bind:value={draft}
						maxlength={MAX_NAME_LENGTH}
						autocomplete="name"
						placeholder={m.profile_name_label()}
					/>
					<button type="submit" class="primary">{m.profile_name_save()}</button>
					<button type="button" class="secondary" onclick={() => (editing = false)}
						>{m.profile_name_cancel()}</button
					>
				</form>
			{:else if profile.prefs.name}
				<h1>
					<span class="name">{profile.prefs.name}</span>
					<button
						type="button"
						id="profile-name-edit"
						class="icon"
						aria-label={m.profile_edit_name()}
						onclick={startEdit}><Icon name="edit" size={16} /></button
					>
				</h1>
			{:else}
				<h1>
					<button type="button" id="profile-name-edit" class="add-name" onclick={startEdit}
						>{m.profile_add_name()}</button
					>
				</h1>
			{/if}
			<p class="meta" data-testid="profile-since">{since}</p>
			<div class="actions">
				<label class="secondary small">
					<input type="file" accept="image/*" class="sr-only" onchange={choosePhoto} />
					{profile.prefs.photo ? m.profile_change_photo() : m.profile_add_photo()}
				</label>
				{#if profile.prefs.photo}
					<button type="button" class="link" onclick={() => profile.setPhoto(null)}
						>{m.profile_use_initials()}</button
					>
				{/if}
				<a class="link" href={localizeHref("/stats")}>{m.profile_stats_link()}</a>
			</div>
			{#if photoFailed}
				<p role="status" class="caption text-red-ink">{m.profile_photo_failed()}</p>
			{/if}
		</div>
	</section>

	{@render children?.()}

	{#if profile.prefs.showAchievements && profile.loaded}
		<section class="next-up" aria-labelledby="next-heading">
			<h2 id="next-heading">{m.profile_next_up()}</h2>
			<ul>
				{#each next as item (item.id)}
					<li>
						<Dial
							label={m.badge_locked({ name: item.name })}
							mark={item.mark}
							progress={item.progress}
							earned={false}
							size={56}
						/>
						<div class="next-text">
							<p class="next-name">{item.name}</p>
							<p class="rule">{item.rule}</p>
							{#if item.sofarText}<p class="sofar">{item.sofarText}</p>{/if}
						</div>
					</li>
				{:else}
					<li class="none"><p class="rule">{m.profile_next_none()}</p></li>
				{/each}
			</ul>
		</section>

		<section class="shelf" aria-labelledby="shelf-heading">
			<div class="shelf-head">
				<h2 id="shelf-heading">{m.profile_earned()}</h2>
				<p class="count" data-testid="earned-count">
					{m.profile_earned_count({ count: shelf.length, total: all.length })}
				</p>
			</div>
			{#if shelf.length > 0}
				<ul class="earned">
					{#each shelf as item (item.id)}
						<li class:fresh={fresh.has(item.id)}>
							<Dial
								label={m.badge_earned({ name: item.name })}
								mark={item.mark}
								progress={1}
								earned
								size={64}
							/>
							<button
								type="button"
								class="badge"
								aria-expanded={picked === item.id}
								aria-controls="badge-detail"
								onclick={() => pick(item.id)}>{item.name}</button
							>
							<span class="badge-sub" data-testid="earned-date">{dateOf(item.earnedAt)}</span>
							{#if fresh.has(item.id)}<span class="new">{m.profile_new()}</span>{/if}
						</li>
					{/each}
				</ul>
				<p class="detail" id="badge-detail" aria-live="polite">
					{#if chosen}
						<b>{chosen.name}.</b>
						<span>{chosen.rule}</span>
						{m.profile_earned_on({ date: dateOf(chosen.earnedAt) })}
					{/if}
				</p>
			{:else}
				<p class="empty-shelf">{m.profile_earned_empty()}</p>
			{/if}
		</section>

		{#if ahead.length > 0}
			<details class="ahead">
				<summary><h2>{m.profile_still_ahead()}</h2></summary>
				{#each ahead as group (group.series)}
					<div class="series">
						<h3>{seriesName(group.series)}</h3>
						<ul>
							{#each group.items as item (item.id)}
								<li>
									<Dial
										label={m.badge_locked({ name: item.name })}
										mark={item.mark}
										progress={item.progress}
										earned={false}
										size={40}
									/>
									<p><b>{item.name}</b> <span>{item.sofarText || item.rule}</span></p>
								</li>
							{/each}
						</ul>
					</div>
				{/each}
			</details>
		{/if}
	{/if}

	<section class="prefs" aria-labelledby="prefs-heading">
		<h2 id="prefs-heading">{m.profile_prefs()}</h2>
		<label class="switch">
			<input
				type="checkbox"
				role="switch"
				checked={profile.prefs.showAchievements}
				onchange={(event) => profile.setShowAchievements(event.currentTarget.checked)}
			/>
			<span class="track" aria-hidden="true"></span>
			<span><b>{m.profile_show_achievements()}</b> {m.profile_show_achievements_note()}</span>
		</label>
		<label class="switch">
			<input
				type="checkbox"
				role="switch"
				checked={chime}
				disabled={!profile.prefs.showAchievements}
				onchange={(event) => sound.setChimeOnUnlock(event.currentTarget.checked)}
			/>
			<span class="track" aria-hidden="true"></span>
			<span><b>{m.profile_chime()}</b> {m.profile_chime_note()}</span>
		</label>
	</section>
</div>

<style>
	.profile {
		width: 100%;
		max-width: 48rem;
		margin-inline: auto;
		padding: var(--spacing-s-3) var(--spacing-gutter) var(--spacing-s-5);
		font-family: var(--font-sans);
		color: var(--color-ink);
	}

	h1,
	h2,
	h3,
	p {
		margin: 0;
	}

	h2 {
		font-size: 1.125rem;
		font-weight: 700;
		letter-spacing: -0.015em;
	}

	.rule {
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.45;
	}

	/* Identity */
	.identity {
		display: flex;
		align-items: center;
		gap: 1.25rem;
		padding-block: 0.5rem 2rem;
	}

	.avatar {
		display: grid;
		place-items: center;
		flex: none;
		width: 5.5rem;
		height: 5.5rem;
		border-radius: 50%;
		overflow: hidden;
		background: var(--color-accent);
		color: var(--color-on-accent);
		font-size: 2rem;
		font-weight: 650;
		letter-spacing: -0.02em;
	}

	.avatar.blank {
		background: var(--color-paper-2);
	}

	.avatar img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.who {
		display: grid;
		gap: 0.375rem;
		min-width: 0;
	}

	h1 {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		font-size: clamp(1.5rem, 1.2rem + 1.5vw, 2.25rem);
		font-weight: 700;
		letter-spacing: -0.025em;
		line-height: 1.15;
		overflow-wrap: anywhere;
	}

	.name {
		min-width: 0;
	}

	.meta {
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		font-variant-numeric: tabular-nums;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		margin-top: 0.375rem;
	}

	.name-form {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.name-form input {
		flex: 1 1 12rem;
		min-width: 0;
		min-height: 2.75rem;
		padding: 0 0.75rem;
		border: 2px solid var(--color-accent);
		border-radius: var(--radius-control);
		background: var(--color-paper);
		color: var(--color-ink);
		font: 600 1.125rem/1 var(--font-sans);
	}

	.add-name {
		min-height: 2.75rem;
		padding: 0;
		border: 0;
		background: none;
		color: var(--color-accent-ink);
		font: inherit;
		text-align: start;
		cursor: pointer;
		text-decoration: underline;
		text-decoration-thickness: 2px;
		text-underline-offset: 0.2em;
	}

	/* Controls */
	.primary,
	.secondary {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		padding: 0 1rem;
		border-radius: var(--radius-control);
		font: 600 0.875rem/1 var(--font-sans);
		cursor: pointer;
	}

	.primary {
		border: 0;
		background: var(--color-accent);
		color: var(--color-on-accent);
	}

	.primary:hover {
		background: var(--color-accent-hover);
	}

	.secondary {
		border: 1px solid var(--color-ink-3);
		background: transparent;
		color: var(--color-ink-2);
		font-weight: 500;
	}

	.secondary:hover {
		color: var(--color-ink);
		background: color-mix(in oklab, var(--color-ink) 5%, transparent);
	}

	.secondary:focus-within {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	.icon {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 2.75rem;
		height: 2.75rem;
		border: 0;
		border-radius: var(--radius-control);
		background: none;
		color: var(--color-ink-3);
		cursor: pointer;
	}

	.icon:hover {
		color: var(--color-ink);
		background: color-mix(in oklab, var(--color-ink) 6%, transparent);
	}

	.link {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		padding: 0;
		border: 0;
		background: none;
		color: var(--color-accent-ink);
		font: 500 0.9375rem/1.4 var(--font-sans);
		text-decoration: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	.link:hover {
		text-decoration-thickness: 2px;
	}

	:is(button, input, a):focus-visible {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	/* Next up */
	.next-up,
	.shelf,
	.prefs {
		display: grid;
		gap: 1rem;
		padding-block: 1.75rem;
		border-top: 1px solid var(--color-rule);
	}

	.next-up ul,
	.series ul,
	ul.earned {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.next-up ul {
		display: grid;
		gap: 1.25rem;
	}

	@media (min-width: 720px) {
		.next-up ul {
			grid-template-columns: 1fr 1fr;
			gap: 2rem;
		}

		/* A new reader's three Dials sit in one row, never two and a straggler. */
		.next-up ul:has(> li:nth-child(3)) {
			grid-template-columns: repeat(3, 1fr);
			gap: 1.5rem;
		}

		.next-up ul:has(> li:nth-child(3)) li {
			flex-direction: column;
			gap: 0.75rem;
		}
	}

	.next-up li {
		display: flex;
		align-items: flex-start;
		gap: 1rem;
	}

	.next-text {
		display: grid;
		gap: 0.25rem;
		flex: 1;
		min-width: 0;
	}

	.next-name {
		font-weight: 650;
		font-size: 1.0625rem;
	}

	.sofar {
		margin-top: 0.125rem;
		color: var(--color-ink-2);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}

	/* The shelf */
	.shelf-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}

	.count {
		color: var(--color-ink-2);
		font-size: 0.875rem;
		font-variant-numeric: tabular-nums;
	}

	ul.earned {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
		gap: 0.5rem;
	}

	ul.earned li {
		position: relative;
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 0.25rem;
		padding: 0.625rem 0.25rem;
		border-radius: 12px;
		text-align: center;
		transition: background-color var(--motion-quick) var(--motion-ease);
	}

	ul.earned li:has(.badge:hover),
	ul.earned li:has(.badge[aria-expanded="true"]) {
		background: color-mix(in oklab, var(--color-ink) 5%, transparent);
	}

	/* The name is the button; the whole tile answers it. */
	.badge {
		margin-top: 0.25rem;
		padding: 0;
		border: 0;
		background: none;
		color: var(--color-ink);
		font: 600 0.875rem/1.25 var(--font-sans);
		cursor: pointer;
	}

	.badge::after {
		content: "";
		position: absolute;
		inset: 0;
		border-radius: 12px;
	}

	.badge:focus-visible {
		outline: none;
	}

	.badge:focus-visible::after {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	.badge-sub {
		color: var(--color-ink-2);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}

	.new {
		color: var(--color-accent-ink);
		font-size: 0.8125rem;
		font-weight: 650;
	}

	.fresh {
		background: color-mix(in oklab, var(--color-accent) 9%, transparent);
	}

	.detail {
		max-width: 65ch;
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.5;
	}

	.detail:empty {
		display: none;
	}

	.detail b {
		color: var(--color-ink);
		font-weight: 600;
	}

	.empty-shelf {
		max-width: 46ch;
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.5;
	}

	/* Still ahead */
	.ahead {
		padding-block: 1.25rem;
		border-top: 1px solid var(--color-rule);
	}

	.ahead summary {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		cursor: pointer;
		list-style: none;
	}

	.ahead summary::-webkit-details-marker {
		display: none;
	}

	.ahead summary::after {
		content: "";
		width: 0.5rem;
		height: 0.5rem;
		border-right: 2px solid var(--color-ink-3);
		border-bottom: 2px solid var(--color-ink-3);
		rotate: -45deg;
		transition: rotate var(--motion-quick) var(--motion-ease);
	}

	.ahead[open] summary::after {
		rotate: 45deg;
	}

	.ahead summary:focus-visible {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	.series {
		display: grid;
		gap: 0.5rem;
		margin-top: 1rem;
	}

	h3 {
		color: var(--color-ink-2);
		font-size: 0.875rem;
		font-weight: 600;
	}

	.series ul {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
		gap: 0.5rem 1.5rem;
	}

	.series li {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.series li p {
		display: grid;
		color: var(--color-ink-2);
		font-size: 0.8125rem;
		line-height: 1.35;
		font-variant-numeric: tabular-nums;
	}

	.series li b {
		color: var(--color-ink);
		font-size: 0.875rem;
		font-weight: 600;
	}

	/* Switches */
	.switch {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		min-height: 2.75rem;
		cursor: pointer;
		color: var(--color-ink-2);
		font-size: 0.9375rem;
		line-height: 1.4;
	}

	.switch b {
		display: block;
		color: var(--color-ink);
		font-weight: 600;
	}

	.switch input {
		position: absolute;
		opacity: 0;
		width: 2.5rem;
		height: 1.5rem;
		margin: 0;
	}

	.track {
		position: relative;
		flex: none;
		width: 2.5rem;
		height: 1.5rem;
		border-radius: 999px;
		background: var(--color-ink-3);
		/* The input under it takes the press. */
		pointer-events: none;
		transition: background-color var(--motion-quick) var(--motion-ease);
	}

	.track::after {
		content: "";
		position: absolute;
		top: 3px;
		left: 3px;
		width: 1.125rem;
		height: 1.125rem;
		border-radius: 50%;
		background: var(--color-paper);
		transition: translate var(--motion-quick) var(--motion-ease);
	}

	.switch input:checked + .track {
		background: var(--color-accent);
	}

	.switch input:checked + .track::after {
		translate: 1rem 0;
	}

	.switch input:focus-visible + .track {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	.switch:has(input:disabled) {
		opacity: 0.6;
		cursor: default;
	}

	@media (max-width: 480px) {
		ul.earned {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 0.25rem;
		}

		ul.earned li :global(.dial) {
			width: 3.5rem;
			height: 3.5rem;
		}

		.identity {
			align-items: flex-start;
		}

		.avatar {
			width: 4.5rem;
			height: 4.5rem;
			font-size: 1.625rem;
		}
	}
</style>
