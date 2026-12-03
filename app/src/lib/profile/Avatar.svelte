<script lang="ts">
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import FocusMark from "./FocusMark.svelte";
import { profile } from "./state.svelte.ts";

let { current }: { current: boolean } = $props();
</script>

<!-- The way to the profile from anywhere in the app: the photo, the initials on the accent
     disc, or the focus mark. Never an emoji or an empty circle. -->
<a
	href={localizeHref("/account")}
	class="avatar"
	class:blank={!profile.prefs.photo && !profile.initials}
	aria-label={profile.dot ? m.profile_link_new() : m.profile_link()}
	aria-current={current ? "page" : undefined}
>
	{#if profile.prefs.photo}
		<img src={profile.prefs.photo} alt="" />
	{:else if profile.initials}
		<span aria-hidden="true">{profile.initials}</span>
	{:else}
		<FocusMark size={30} />
	{/if}
	{#if profile.dot}<i class="dot" data-testid="avatar-dot" aria-hidden="true"></i>{/if}
</a>

<style>
	/* A 36px face inside a 44px target. */
	.avatar {
		position: relative;
		display: grid;
		place-items: center;
		flex: none;
		width: 2.25rem;
		height: 2.25rem;
		margin: 0.25rem;
		border-radius: 50%;
		background: var(--color-accent);
		color: var(--color-on-accent);
		font: 650 0.8125rem/1 var(--font-sans);
		letter-spacing: 0;
		text-decoration: none;
	}

	/* The outline keeps the target 44px across without growing the face. */
	.avatar::before {
		content: "";
		position: absolute;
		inset: -0.25rem;
		border-radius: 50%;
	}

	/* On the narrowest phones the header keeps one line: the face drops its margin and the
	   outline alone keeps the 44px target. */
	@media (max-width: 400px) {
		.avatar {
			margin: 0;
		}
	}

	.avatar.blank {
		background: var(--color-paper-2);
	}

	.avatar:focus-visible {
		outline: 2px solid var(--color-accent-ink);
		outline-offset: 2px;
	}

	img {
		width: 100%;
		height: 100%;
		border-radius: 50%;
		object-fit: cover;
	}

	.dot {
		position: absolute;
		top: -1px;
		right: -1px;
		width: 0.625rem;
		height: 0.625rem;
		border: 2px solid var(--color-paper);
		border-radius: 50%;
		background: var(--color-red);
	}
</style>
