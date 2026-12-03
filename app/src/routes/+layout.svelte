<script lang="ts">
import { onMount } from "svelte";
import "../app.css";
import { audio } from "#lib/audio/instance.ts";
import { attachInterfaceSounds } from "#lib/audio/interface-sounds.ts";
import FeedbackButton from "#lib/feedback/FeedbackButton.svelte";
import LegacyNotice from "#lib/legacy-import/LegacyNotice.svelte";
import { legacyNotice } from "#lib/legacy-import/notice.svelte.ts";
import NewsletterForm from "#lib/NewsletterForm.svelte";
import { newsletterPageFor, showsFooterForm } from "#lib/newsletter.ts";
import { m } from "#lib/paraglide/messages.js";
import { deLocalizeUrl, localizeHref } from "#lib/paraglide/runtime.js";
import Avatar from "#lib/profile/Avatar.svelte";
import { watchAchievements } from "#lib/profile/state.svelte.ts";
import UpdateNotice from "#lib/pwa/UpdateNotice.svelte";
import { startUpdateWatch } from "#lib/pwa/updates.svelte.ts";
import { startErrorCapture, trackPageview } from "#lib/telemetry.ts";
import { theme } from "#lib/theme.svelte.ts";
import {
	type Appearance,
	applyTheme,
	THEME_COLORS,
	type ThemeFamily,
} from "#lib/theme.ts";
import Wordmark from "#lib/Wordmark.svelte";
import { afterNavigate } from "$app/navigation";
import { page } from "$app/state";

let { children } = $props();

// Uncaught errors are reported by code and stack frames only, never their message.
onMount(startErrorCapture);

// Buttons, links and switches make a short sound, on every page.
onMount(() => attachInterfaceSounds(window, audio()));

// A reader who comes from 1.x: bring the Library over on the first load, then say so once.
// A page of the app has read its saved settings already, so it reloads to pick up the new ones.
onMount(() => {
	void legacyNotice.start(page.route.id?.startsWith("/(app)") ?? false);
});

// Tell the reader, in a plain line, when a new version of the app is waiting.
onMount(startUpdateWatch);

// One route-only $pageview per page, on first load and on every client-side navigation.
afterNavigate((navigation) =>
	trackPageview(navigation.to?.url.pathname ?? window.location.pathname),
);

// A page fades in where the Theme gives it a `--page-enter` (app.css). <main> stays through
// a client-side navigation, so the mark that plays it is taken off and put back.
let main: HTMLElement;
afterNavigate(({ type, from, to }) => {
	// The first load has no page to leave: <main> arrives already marked.
	if (type === "enter" || from?.url.pathname === to?.url.pathname) return;
	delete main.dataset.enter;
	void main.offsetWidth;
	main.dataset.enter = "";
});

const inApp = $derived(page.route.id?.startsWith("/(app)") ?? false);

// The avatar's dot follows the Library on every app page: what is earned, and what is New.
$effect(() => {
	if (inApp) return watchAchievements();
});

// The path without a locale prefix or a trailing slash, as the route tables list it.
const path = $derived(
	deLocalizeUrl(page.url).pathname.replace(/(.)\/+$/, "$1"),
);
// Not on a reading surface, and not where the page carries the full block itself.
const showForm = $derived(showsFooterForm(path));

// App routes follow the saved theme and, unless the reader chose, the system's light or
// dark; public pages are always Editorial in light. Switching only changes two attributes on
// the root, so nothing reloads and the reader keeps its place.
$effect(() => {
	const family = inApp ? theme.family : "editorial";
	const scheme = inApp ? theme.scheme : "light";
	applyTheme(document.documentElement, family, scheme);
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", THEME_COLORS[family][scheme]);
});

const nav = $derived([
	{ href: "/reader", label: m.nav_reader(), essential: false },
	{ href: "/library", label: m.nav_library(), essential: true },
	{ href: "/stats", label: m.nav_stats(), essential: false },
	{ href: "/training", label: m.nav_training(), essential: false },
]);

// The link to the page the reader is on is underlined. A page inside a section (a drill
// under Training) marks its section's link too, as the place the reader is within.
function current(href: string): "page" | "true" | undefined {
	const path = page.url.pathname;
	if (path === href) return "page";
	return path.startsWith(`${href}/`) ? "true" : undefined;
}

const families = $derived<{ id: ThemeFamily; label: string }[]>([
	{ id: "speeedy", label: m.theme_speeedy() },
	{ id: "editorial", label: m.theme_editorial() },
	{ id: "cozy", label: m.theme_cozy() },
]);

const appearances = $derived<{ id: Appearance; label: string }[]>([
	{ id: "system", label: m.theme_system() },
	{ id: "light", label: m.theme_light() },
	{ id: "dark", label: m.theme_dark() },
]);
</script>

<a
	class="absolute left-gutter top-s-1 z-10 -translate-y-24 bg-ink px-s-2 py-s-1 text-paper focus:translate-y-0"
	href="#main">{m.skip_to_content()}</a
>

<header class="flex flex-wrap items-center justify-between gap-x-s-2 px-gutter py-s-2 max-[400px]:gap-x-s-1">
	<!-- Inside the app, home is the Library; on a public page, the front door. -->
	<a href={localizeHref(inApp ? "/library" : "/")} class="wordmark inline-flex min-h-11 items-center" aria-label={m.site_name()}>

		<Wordmark />
	</a>
	<div class="flex items-center gap-s-4 max-[860px]:gap-s-2 max-[400px]:gap-s-1">
		<nav aria-label={m.nav_label()} class="label flex items-center gap-s-4 max-[860px]:gap-s-2">
			{#each nav as item (item.href)}
				<a
					href={localizeHref(item.href)}
					aria-current={current(item.href)}
					class="inline-flex min-h-11 items-center no-underline hover:underline aria-[current]:underline {item.essential
						? ''
						: 'max-[860px]:hidden'}">{item.label}</a
				>
			{/each}
		</nav>
		{#if inApp}
			<button
				type="button"
				class="segment border-2 border-ink max-[400px]:px-s-1"
				popovertarget="theme-picker">{m.theme_button()}</button
			>
			<!-- No display class on the popover itself: it would beat the rule that hides it. -->
			<div id="theme-picker" popover class="picker border-2 border-ink bg-paper p-s-3">
				<div class="grid gap-s-3">
				<fieldset class="grid gap-s-1">
					<legend class="caption mb-s-1 text-ink-2">{m.theme_family_legend()}</legend>
					{#each families as item (item.id)}
						<label class="choice label">
							<input
								type="radio"
								name="theme-family"
								value={item.id}
								checked={theme.family === item.id}
								onchange={() => theme.setFamily(item.id)}
							/>
							{item.label}
						</label>
					{/each}
				</fieldset>
				<fieldset class="grid gap-s-1">
					<legend class="caption mb-s-1 text-ink-2">{m.theme_appearance_legend()}</legend>
					{#each appearances as item (item.id)}
						<label class="choice label">
							<input
								type="radio"
								name="theme-appearance"
								value={item.id}
								checked={theme.appearance === item.id}
								onchange={() => theme.setAppearance(item.id)}
							/>
							{item.label}
						</label>
					{/each}
				</fieldset>
				</div>
			</div>
			<Avatar current={path === "/account"} />
		{/if}
	</div>
</header>

<LegacyNotice />

<main id="main" class="pb-s-6" data-enter bind:this={main}>
	{@render children()}
</main>

<UpdateNotice />

<!-- The reader carries its own way to feedback, inside the part of it that scrolls. -->
{#if path !== "/reader"}
	<footer class="page-column mt-s-5 pb-s-4">
		<div class="rule-heavy grid gap-s-3 pt-s-4">
			{#if showForm}
				<NewsletterForm page={newsletterPageFor(path)} />
				<p class="caption text-ink-3">{m.newsletter_address()}</p>
			{/if}
			<FeedbackButton />
		</div>
	</footer>
{/if}

<style>
	/* A popover sits in the top layer, so it is placed against the viewport: under the
	   header, on the right edge, like a menu dropped from the toggle. */
	.picker {
		inset: auto;
		top: 4.5rem;
		right: var(--spacing-gutter);
		margin: 0;
		min-width: 14rem;
		border-radius: var(--radius-control);
		color: var(--color-ink);
	}
</style>
