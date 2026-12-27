<script lang="ts">
import { onDestroy, onMount } from "svelte";
import { markLaunchOffer, watchLaunchOffer } from "#lib/launch-offer.ts";
import { startLegacyImport } from "#lib/legacy-import/start.ts";
import { plusFigures } from "#lib/legal/figures.ts";
import { PLUS_ON_SALE } from "#lib/legal/status.ts";
import type { DocumentMeta } from "#lib/library/store.ts";
import PasteBox from "#lib/PasteBox.svelte";
import { m } from "#lib/paraglide/messages.js";
import { localizeHref } from "#lib/paraglide/runtime.js";
import { startDemo, startReader } from "#lib/reader/start.ts";
import Seo from "#lib/Seo.svelte";
import { SITE_ORIGIN } from "#lib/seo/site.ts";
import { buildWebApplication, renderJsonLd } from "#lib/seo/web-app.ts";
import { plusOffer } from "#lib/support.ts";
import { visitContext } from "#lib/visit.ts";
import { goto } from "$app/navigation";

const figures = plusFigures();
let offer = $state(plusOffer("web", PLUS_ON_SALE));

// A reader who already has a document in their local Library gets one link back to it.
let latest = $state.raw<DocumentMeta | null>(null);

const openLibrary = () =>
	Promise.all([
		import("#lib/library/instance.ts"),
		import("#lib/library/recent.ts"),
	]);

async function findLatest() {
	try {
		await startLegacyImport();
		const [{ library }, { latestDocument }] = await openLibrary();
		latest = await latestDocument(library());
	} catch {
		// Blocked storage: no resume link.
	}
}

async function resume(event: MouseEvent, id: string) {
	const here = !(
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey
	);
	if (here) event.preventDefault();
	const [{ library }] = await openLibrary();
	await library()
		.setCurrent(id)
		.catch(() => undefined);
	if (here) await goto(localizeHref("/reader"));
}

// =========================================================================
// Live Interactive RSVP Stage (ORP centre-line locked)
// =========================================================================
const DEMO_WORDS = (
	"Keep your eyes on the red letter. Every word lands in the exact same spot, so your gaze never jumps across a line. " +
	"Switch speeds whenever you want: slow down for dense PDFs, speed up for articles, and pause with one click."
).split(/\s+/);

function pivotIndex(word: string): number {
	const clean = word.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "");
	const len = clean.length;
	let p = 0;
	if (len <= 1) p = 0;
	else if (len <= 5) p = 1;
	else if (len <= 9) p = 2;
	else if (len <= 13) p = 3;
	else p = 4;
	const lead = word.length - word.replace(/^[^a-zA-Z0-9]+/, "").length;
	return Math.min(Math.max(word.length - 1, 0), lead + p);
}

function splitOrp(word: string) {
	const idx = pivotIndex(word);
	return {
		left: word.slice(0, idx),
		pivot: word.charAt(idx),
		right: word.slice(idx + 1),
	};
}

let wpm = $state(450);
let playing = $state(true);
let wordIdx = $state(0);
let reducedMotion = $state(false);
/** False in the prerendered page, where nothing plays yet and so nothing can be paused. */
let mounted = $state(false);
let heroTimer: ReturnType<typeof setTimeout> | undefined;

const currentWord = $derived(splitOrp(DEMO_WORDS[wordIdx] ?? "reading"));
const heroProgress = $derived(((wordIdx + 1) / DEMO_WORDS.length) * 100);
const activeZoneIdx = $derived(
	wpm <= 300 ? 0 : wpm <= 500 ? 1 : wpm <= 700 ? 2 : 3,
);
const zoneLabel = $derived(
	wpm <= 300
		? "Study & focus"
		: wpm <= 500
			? "Fast reading"
			: wpm <= 700
				? "Skimming"
				: "Sprint",
);

function scheduleHero() {
	clearTimeout(heroTimer);
	if (!playing || reducedMotion) return;
	const w = DEMO_WORDS[wordIdx] ?? "";
	let delay = 60000 / wpm;
	if (/[.!?]$/.test(w)) delay *= 2.0;
	else if (/[,;:]$/.test(w)) delay *= 1.4;
	heroTimer = setTimeout(() => {
		wordIdx = (wordIdx + 1) % DEMO_WORDS.length;
		scheduleHero();
	}, delay);
}

function setSpeed(nextWpm: number) {
	wpm = nextWpm;
	if (playing && !reducedMotion) scheduleHero();
}

function togglePlay() {
	playing = !playing;
	if (playing) scheduleHero();
	else clearTimeout(heroTimer);
}

// =========================================================================
// Interactive 4-Mode Specimen Stage (RSVP / Pacer / Listen / Ticker)
// =========================================================================
type SpecimenMode = "rsvp" | "pacer" | "listen" | "ticker";
const SPECIMEN_WORDS = [
	"Every",
	"mode",
	"shares",
	"the",
	"same",
	"position",
	"so",
	"you",
	"never",
	"lose",
	"your",
	"place.",
];
let activeMode = $state<SpecimenMode>("rsvp");
let modeIdx = $state(0);
let modeTimer: ReturnType<typeof setTimeout> | undefined;

const specimenOrp = $derived(splitOrp(SPECIMEN_WORDS[modeIdx] ?? "mode"));
const modeDescriptions: Record<SpecimenMode, { label: string; text: string }> =
	{
		rsvp: {
			label: "RSVP:",
			text: "One word at a time, pinned on its red optimal recognition point.",
		},
		pacer: {
			label: "Pacer:",
			text: "Full paragraph context with a guided vermilion underline pulling your gaze.",
		},
		listen: {
			label: "Listen:",
			text: "Synced text-to-speech with word-by-word highlight — browser, Kokoro, or server voices.",
		},
		ticker: {
			label: "Ticker:",
			text: "A continuous horizontal ribbon at your chosen WPM for relaxed flow.",
		},
	};

function scheduleMode() {
	clearTimeout(modeTimer);
	if (reducedMotion || activeMode === "ticker") return;
	const delay =
		activeMode === "pacer" ? 280 : activeMode === "listen" ? 310 : 320;
	modeTimer = setTimeout(() => {
		modeIdx = (modeIdx + 1) % SPECIMEN_WORDS.length;
		scheduleMode();
	}, delay);
}

function selectMode(mode: SpecimenMode) {
	activeMode = mode;
	modeIdx = 0;
	scheduleMode();
}

const SPEED_ZONES = [
	{
		range: "200–300 WPM",
		title: "Study & ADHD focus.",
		desc: "Full comprehension, less mind-wandering on dense course PDFs.",
	},
	{
		range: "300–500 WPM",
		title: "Fast everyday reading.",
		desc: "Comfortable pace for articles, essays, and non-fiction with practice.",
	},
	{
		range: "500–700 WPM",
		title: "Skimming.",
		desc: "Catching structure, arguments, and key sections quickly; detail drops off.",
	},
	{
		range: "700+ WPM",
		title: "Sprint drills.",
		desc: "Short bursts to push your ceiling, paired with comprehension benchmarks.",
	},
];

onMount(() => {
	offer = plusOffer(visitContext().surface, PLUS_ON_SALE);
	const less = window.matchMedia("(prefers-reduced-motion: reduce)");
	const follow = () => {
		reducedMotion = less.matches;
		// Under reduced motion these only clear their timers.
		scheduleHero();
		scheduleMode();
	};
	follow();
	mounted = true;
	less.addEventListener("change", follow);
	void findLatest();
	// The launch offer leaves the Plus card at its end if the page stays open.
	const stopOffer = watchLaunchOffer(markLaunchOffer);
	return () => {
		less.removeEventListener("change", follow);
		stopOffer();
	};
});

onDestroy(() => {
	clearTimeout(heroTimer);
	clearTimeout(modeTimer);
});
</script>

<Seo title={m.home_title()} description={m.home_description()} path="/" />

<svelte:head>
	{@html renderJsonLd(
		buildWebApplication(SITE_ORIGIN, {
			name: m.site_name(),
			description: m.home_description(),
		}),
	)}
</svelte:head>

<!-- 1. Full-Bleed Editorial Dark Kinetic Hero -->
<section class="hero-band">
	<div class="hero-axis" aria-hidden="true"></div>
	<div class="page-column hero-inner">
		<div class="hero-head">
			<h1 class="hero-claim enter">
				Read anything <span class="accent-word">faster.</span>
			</h1>
			<p class="hero-lead">{m.home_lead()}</p>
		</div>

		<!-- Live Interactive RSVP Stage -->
		<div class="rsvp-stage" role="group" aria-label="Interactive RSVP speed demonstration" data-testid="live-demo">
			<div class="rsvp-progress-track">
				<div class="rsvp-progress-fill" style="width: {heroProgress.toFixed(1)}%"></div>
			</div>

			<div class="rsvp-window" data-testid="demo-stage">
				<span class="orp-tick-top" aria-hidden="true"></span>
				<span class="orp-tick-bottom" aria-hidden="true"></span>
				<span class="rsvp-word" aria-hidden="true" data-testid="demo-word">
					<span class="rsvp-left">{currentWord.left}</span><span class="rsvp-pivot" data-part="pivot">{currentWord.pivot}</span><span class="rsvp-right">{currentWord.right}</span>
				</span>
				<!-- Over the word, not around it: a button's name has to include the text inside it,
				     and this text changes several times a second. -->
				{#if mounted && !reducedMotion}
					<button
						type="button"
						class="rsvp-toggle"
						onclick={togglePlay}
						aria-label={playing ? "Pause speed demonstration" : "Resume speed demonstration"}
					></button>
				{/if}
			</div>

			<div class="rsvp-controls">
				<div class="speed-group" role="group" aria-label="Reading speed in words per minute">
					{#each [250, 450, 650, 900] as preset (preset)}
						<button
							type="button"
							class="speed-btn"
							aria-pressed={wpm === preset}
							onclick={() => setSpeed(preset)}
						>
							{preset === 900 ? "900 WPM" : preset}
						</button>
					{/each}
				</div>

				<div class="stage-meta">
					<span class="zone-readout">
						<span class="zone-swatch" aria-hidden="true"></span>
						<span>{wpm} WPM · {zoneLabel}</span>
					</span>
					{#if !reducedMotion}
						<!-- Keeps its room until it works, so the row does not shift. -->
						<button
							type="button"
							class="play-btn"
							style:visibility={mounted ? undefined : "hidden"}
							onclick={togglePlay}
						>
							{playing ? "Pause" : "Resume"}
						</button>
					{/if}
				</div>
			</div>
		</div>

		<!-- Direct Zero-Friction Intake (real PasteBox, file drop, demo, resume) -->
		<div class="intake-shell" id="intake">
			<PasteBox
				onstart={(source) => startReader(source)}
				ondemo={startDemo}
			/>
			{#if latest}
				{@const id = latest.id}
				<p class="mt-s-2 break-words text-ink">
					<a
						class="underline"
						href={localizeHref("/reader")}
						onclick={(event) => resume(event, id)}
					>
						{m.home_continue()} <em>{latest.title}</em>
					</a>
				</p>
			{/if}
		</div>
	</div>
</section>

<!-- 2. Full-Bleed Vermilion Poster Band -->
<section class="vermilion-band" aria-label="Why RSVP works">
	<div class="page-column vermilion-grid">
		<p class="big-numeral">{wpm}</p>
		<div class="vermilion-copy">
			<h2>Stop moving your eyes across lines.</h2>
			<p>
				In normal reading, your eyes spend most of their time jumping and refixing. RSVP locks every
				word's pivot letter on the exact same spot so you read straight ahead without drifting.
			</p>
		</div>
	</div>
</section>

<!-- 3. Interactive 4-Mode Specimen Stage -->
<section class="section-paper" id="modes">
	<div class="page-column">
		<h2 class="headline">Four ways to read one document.</h2>
		<p class="lead mt-s-2 max-w-[48ch]">
			Switch between RSVP, Pacer, Listen, and Ticker mid-sentence without ever losing your place.
		</p>

		<div class="mode-tabs mt-s-4" role="tablist" aria-label="Reading modes">
			{#each (["rsvp", "pacer", "listen", "ticker"] as const) as mode (mode)}
				<button
					type="button"
					class="mode-tab"
					role="tab"
					aria-selected={activeMode === mode}
					onclick={() => selectMode(mode)}
				>
					{mode === "rsvp" ? "RSVP" : mode.charAt(0).toUpperCase() + mode.slice(1)}
				</button>
			{/each}
		</div>

		<div class="mode-specimen" role="tabpanel">
			<div class="specimen-canvas">
				{#if activeMode === "rsvp"}
					<div class="spec-rsvp" aria-hidden="true">
						<div class="spec-rsvp-word">
							<span class="rsvp-left">{specimenOrp.left}</span><span class="piv">{specimenOrp.pivot}</span><span class="rsvp-right">{specimenOrp.right}</span>
						</div>
					</div>
				{:else if activeMode === "pacer"}
					<p class="spec-pacer">
						{#each SPECIMEN_WORDS as w, i (i)}
							<span class={i < modeIdx ? "p-read" : i === modeIdx ? "p-now" : "p-next"}>{w}</span>{" "}
						{/each}
					</p>
				{:else if activeMode === "listen"}
					<div class="spec-listen">
						<div class="listen-bars" aria-hidden="true">
							{#each Array.from({ length: 18 }, (_, i) => i) as i (i)}
								{@const h = 6 + ((i * 7 + modeIdx * 11) % 22)}
								<span
									class="listen-bar"
									class:active={i === modeIdx % 18 || i === (modeIdx + 5) % 18}
									style="height: {h}px"
								></span>
							{/each}
						</div>
						<p class="listen-line">
							{#each SPECIMEN_WORDS as w, i (i)}
								{#if i === modeIdx}
									<span class="l-now">{w}</span>{" "}
								{:else}
									{w}{" "}
								{/if}
							{/each}
						</p>
					</div>
				{:else}
					<div class="spec-ticker-wrap" aria-hidden="true">
						<div class="spec-ticker-track">
							Every mode shares the same <span class="t-red">position</span> so you never lose your place · Switch mid-sentence ·
							Every mode shares the same <span class="t-red">position</span> so you never lose your place · Switch mid-sentence ·
						</div>
					</div>
				{/if}
			</div>

			<div class="specimen-foot">
				<span>
					<strong>{modeDescriptions[activeMode].label}</strong> {modeDescriptions[activeMode].text}
				</span>
				<span>Position synced</span>
			</div>
		</div>
	</div>
</section>

<!-- 4. Honest Speed Zones -->
<section class="section-sheet" id="zones">
	<div class="page-column">
		<h2 class="headline">Honest about speed and comprehension.</h2>
		<p class="lead mt-s-2 max-w-[48ch]">
			No "3× faster with 100% retention" hype. Speeedy starts at 250 WPM and shows what comprehension
			to expect at every pace.
		</p>

		<ul class="zones-list mt-s-4">
			{#each SPEED_ZONES as zone, i (zone.range)}
				<li class="zone-row">
					<span class="zone-box" class:current={i === activeZoneIdx} aria-hidden="true"></span>
					<span class="zone-wpm">{zone.range}</span>
					<span class="zone-desc"><strong>{zone.title}</strong> {zone.desc}</span>
				</li>
			{/each}
		</ul>

		<div class="mt-s-4 flex flex-wrap gap-x-s-4 gap-y-s-1 label">
			<a class="underline" href={localizeHref("/learn")}>{m.home_learn()}</a>
			<a class="underline" href={localizeHref("/spreeder-alternative")}>{m.home_alternative()}</a>
		</div>
	</div>
</section>

<!-- 5. Free vs. Plus Architectural Split -->
<section class="section-paper" id="plus">
	<div class="page-column">
		<h2 class="headline">Free to read. Plus for sync, server voices, and what's next.</h2>
		<p class="lead mt-s-2 max-w-[50ch]">
			You never need an account to read. What's free stays free.
			Plus pays for servers and new features, and Plus readers help choose what we build next.
		</p>

		<div class="pricing-grid mt-s-4" class:single-col={!offer.price}>
			<div class="plan-free">
				<div>
					<h3 class="plan-title">Free</h3>
					<div class="plan-price-row">
						<span class="price-main paid">$0</span>
						<span class="price-unit">No account needed</span>
					</div>
					<ul class="plan-list">
						<li><strong>All four modes:</strong> RSVP, Pacer, Ticker &amp; Listen</li>
						<li><strong>Listen:</strong> Browser voices and the on-device Kokoro voice</li>
						<li><strong>Unlimited local imports:</strong> PDF, EPUB, DOCX, TXT, URLs</li>
						<li><strong>Display aids:</strong> Bionic, OpenDyslexic, color tints &amp; 3 themes</li>
						<li><strong>Training &amp; stats:</strong> Benchmarks, speed ramps, streaks &amp; Pomodoro</li>
						<li><strong>Local-first privacy:</strong> Your library stays in your browser</li>
					</ul>
				</div>
				<a href="#intake" class="button-ghost w-full justify-center">Start reading free</a>
			</div>

			{#if offer.price}
				<div class="plan-plus paid">
					<div>
						<h3 class="plan-title">Speeedy Plus</h3>
						<!-- Both prices are in the built page; app.css shows the launch one only while
						     it runs (src/lib/launch-offer.ts), so no page promises it after the end. -->
						<div class="plan-price-row" data-offer="launch">
							<span class="price-strike">{figures.annual}</span>
							<span class="price-main">{figures.launch}</span>
							<span class="price-unit">first year · then {figures.annual}/yr (or {figures.monthly}/mo)</span>
						</div>
						<div class="plan-price-row" data-offer="normal">
							<span class="price-main">{figures.annual}</span>
							<span class="price-unit">a year · or {figures.monthly}/mo</span>
						</div>

						<div class="promo-strip" data-offer="launch">
							<span>Launch offer · Save $20</span>
							<span>Until {figures.launchEnds}</span>
						</div>

						<ul class="plan-list">
							<li><strong>{figures.sync} Cloud Sync:</strong> Resume the exact word &amp; stats across desktop, phone &amp; tablet</li>
							<li><strong>{figures.hours} hrs/mo Server Voices:</strong> Natural neural voices in Listen mode</li>
							<li><strong>Custom Themes:</strong> Your own four colours on a built-in Theme, up to 20, on every device with Sync</li>
							<li><strong>The full Course:</strong> Lessons 3 to 7 on choosing a pace that suits the text. Lessons 1 and 2 are free</li>
							<li><strong>Priority feedback:</strong> Plus readers' bug reports &amp; feature requests jump to the front of the roadmap</li>
						</ul>
					</div>

					<div>
						<a
							href={localizeHref(offer.checkout ? "/account/checkout" : "/plus")}
							class="btn-plus"
						>
							<span data-offer="launch">Get Plus · {figures.launch} first year</span>
							<span data-offer="normal">Get Plus · {figures.annual} a year</span>
						</a>
						<p class="plan-footnote">
							<span data-offer="launch">
								Discount applies automatically at checkout, for an Account that has never had
								Plus.
							</span>
							Cancel any time.
						</p>
					</div>
				</div>
			{/if}
		</div>

		<p class="caption mt-s-4 text-ink-2">
			{m.home_fact_open()}
			<a class="underline text-ink" href="https://github.com/sami-29/speeedy">{m.home_source_link()}</a>
			· {m.home_fact_account()}
		</p>
	</div>
</section>

<style>
	:global(html[data-surface="twa"]) .paid {
		display: none;
	}

	/* 1. Editorial Dark Hero */
	.hero-band {
		position: relative;
		background: #111314;
		color: #ecece6;
		padding-block: var(--spacing-s-5) var(--spacing-s-5);
		border-top: 2px solid #33383a;
		border-bottom: 4px solid var(--color-ink);
		overflow: hidden;
	}

	.hero-axis {
		position: absolute;
		left: 50%;
		top: 0;
		bottom: 0;
		width: 1px;
		background: #33383a;
		pointer-events: none;
	}

	.hero-inner {
		position: relative;
		z-index: 1;
	}

	.hero-head {
		display: flex;
		justify-content: space-between;
		align-items: flex-end;
		gap: var(--spacing-s-3);
		flex-wrap: wrap;
		padding-bottom: var(--spacing-s-3);
		margin-bottom: var(--spacing-s-3);
		border-bottom: 2px solid #33383a;
	}

	.hero-claim {
		font-size: clamp(2.25rem, 1.5rem + 3vw, 3.6rem);
		font-weight: 840;
		line-height: 0.98;
		letter-spacing: -0.03em;
		font-variation-settings: "wdth" 84;
		color: #ecece6;
		max-width: 14ch;
	}

	.accent-word {
		color: #ff5a3c;
	}

	.hero-lead {
		font-size: 1.0625rem;
		line-height: 1.4;
		color: #b9b9b2;
		max-width: 30ch;
	}

	/* Live RSVP Stage */
	.rsvp-stage {
		background: #1b1e1f;
		border: 2px solid #ecece6;
		margin-bottom: var(--spacing-s-3);
	}

	.rsvp-progress-track {
		height: 4px;
		background: #33383a;
		width: 100%;
		overflow: hidden;
	}

	.rsvp-progress-fill {
		height: 100%;
		background: #ff5a3c;
		transition: width 80ms linear;
	}

	.rsvp-window {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 164px;
		overflow: hidden;
	}

	.rsvp-toggle {
		position: absolute;
		inset: 0;
		background: transparent;
		border: none;
		cursor: pointer;
	}

	.rsvp-toggle:focus-visible {
		outline: 3px solid #ff5a3c;
		outline-offset: -3px;
	}

	.orp-tick-top,
	.orp-tick-bottom {
		position: absolute;
		left: 50%;
		transform: translateX(-50%);
		width: 3px;
		height: 18px;
		background: #ff5a3c;
		pointer-events: none;
	}
	.orp-tick-top { top: 14px; }
	.orp-tick-bottom { bottom: 14px; }

	.rsvp-word {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: baseline;
		width: 100%;
		padding-inline: var(--spacing-s-3);
		font-size: clamp(2.5rem, 1.5rem + 4.5vw, 4.5rem);
		font-weight: 780;
		line-height: 1;
		letter-spacing: -0.025em;
		font-variation-settings: "wdth" 100;
		color: #ecece6;
	}

	.rsvp-left { text-align: right; white-space: pre; }
	.rsvp-pivot { color: #ff5a3c; }
	.rsvp-right { text-align: left; white-space: pre; }

	.rsvp-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--spacing-s-2);
		flex-wrap: wrap;
		padding: 12px 16px;
		border-top: 2px solid #33383a;
		background: #111314;
	}

	.speed-group {
		display: inline-flex;
		border: 2px solid #ecece6;
	}

	.speed-btn {
		background: transparent;
		color: #ecece6;
		border: none;
		border-right: 2px solid #ecece6;
		padding: 8px 14px;
		font-size: 0.875rem;
		font-weight: 750;
		font-feature-settings: "tnum";
		cursor: pointer;
	}
	.speed-btn:last-child { border-right: none; }
	.speed-btn:hover { background: #1b1e1f; }
	.speed-btn[aria-pressed="true"] {
		background: #ecece6;
		color: #111314;
	}

	.stage-meta {
		display: flex;
		align-items: center;
		gap: var(--spacing-s-2);
	}

	.zone-readout {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		font-size: 0.875rem;
		font-weight: 650;
		color: #b9b9b2;
	}

	.zone-swatch {
		width: 12px;
		height: 12px;
		background: #ff5a3c;
		display: inline-block;
	}

	.play-btn {
		background: transparent;
		color: #ecece6;
		border: 2px solid #ecece6;
		padding: 8px 14px;
		font-size: 0.875rem;
		font-weight: 750;
		cursor: pointer;
	}
	.play-btn:hover {
		background: #ecece6;
		color: #111314;
	}

	/* Paper Intake Shell inside Dark Hero */
	.intake-shell {
		background: var(--color-paper);
		color: var(--color-ink);
		border: 2px solid #ecece6;
		padding: var(--spacing-s-3);
	}

	/* 2. Vermilion Poster Band */
	.vermilion-band {
		background: var(--color-red);
		color: var(--color-on-red);
		padding-block: var(--spacing-s-4);
		border-bottom: 4px solid var(--color-ink);
	}

	.vermilion-grid {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: var(--spacing-s-4);
		align-items: center;
	}

	.big-numeral {
		font-size: clamp(4.5rem, 3rem + 6vw, 7rem);
		font-weight: 840;
		line-height: 0.8;
		letter-spacing: -0.04em;
		font-variation-settings: "wdth" 112;
		font-feature-settings: "tnum";
	}

	.vermilion-copy h2 {
		font-size: clamp(1.5rem, 1.2rem + 1.2vw, 2rem);
		font-weight: 820;
		line-height: 1.08;
		letter-spacing: -0.02em;
		font-variation-settings: "wdth" 86;
		margin-bottom: var(--spacing-s-1);
	}

	.vermilion-copy p {
		max-width: 48ch;
		line-height: 1.45;
		color: var(--color-on-red);
	}

	/* 3 & 4. Paper & Sheet Bands */
	.section-paper {
		background: var(--color-paper);
		color: var(--color-ink);
		padding-block: var(--spacing-s-5);
		border-bottom: 4px solid var(--color-ink);
	}

	.section-sheet {
		background: var(--color-paper-2);
		color: var(--color-ink);
		padding-block: var(--spacing-s-5);
		border-bottom: 4px solid var(--color-ink);
	}

	/* Mode Specimen */
	.mode-tabs {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		border: 2px solid var(--color-ink);
	}

	.mode-tab {
		background: var(--color-paper);
		color: var(--color-ink);
		border: none;
		border-right: 2px solid var(--color-ink);
		padding: 12px 10px;
		font-size: 0.9375rem;
		font-weight: 750;
		cursor: pointer;
	}
	.mode-tab:last-child { border-right: none; }
	.mode-tab:hover { background: var(--color-paper-2); }
	.mode-tab[aria-selected="true"] {
		background: var(--color-ink);
		color: var(--color-paper);
	}

	.mode-specimen {
		border: 2px solid var(--color-ink);
		border-top: none;
		background: var(--color-paper-2);
		padding: var(--spacing-s-3);
		min-height: 184px;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: var(--spacing-s-2);
	}

	.specimen-canvas {
		min-height: 96px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.spec-rsvp {
		position: relative;
		width: 100%;
		padding-block: 18px;
	}
	.spec-rsvp::before,
	.spec-rsvp::after {
		content: "";
		position: absolute;
		left: 50%;
		transform: translateX(-50%);
		width: 3px;
		height: 12px;
		background: var(--color-red);
	}
	.spec-rsvp::before { top: 0; }
	.spec-rsvp::after { bottom: 0; }

	.spec-rsvp-word {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		font-size: 2.5rem;
		font-weight: 800;
		line-height: 1;
		letter-spacing: -0.025em;
	}
	.spec-rsvp-word .piv { color: var(--color-red); }

	.spec-pacer {
		font-size: 1.125rem;
		line-height: 1.75;
		max-width: 52ch;
	}
	.p-read { color: var(--color-ink-3); }
	.p-now {
		color: var(--color-ink);
		font-weight: 750;
		box-shadow: inset 0 -4px 0 0 var(--color-red);
		padding-bottom: 2px;
	}
	.p-next { color: var(--color-ink); }

	.spec-listen {
		width: 100%;
		display: grid;
		gap: var(--spacing-s-2);
	}
	.listen-bars {
		display: flex;
		align-items: flex-end;
		gap: 4px;
		height: 28px;
	}
	.listen-bar {
		width: 5px;
		background: var(--color-ink);
		transition: height 120ms linear;
	}
	.listen-bar.active { background: var(--color-red); }
	.listen-line {
		font-size: 1.125rem;
		line-height: 1.6;
		color: var(--color-ink-2);
	}
	.l-now {
		background: var(--color-red);
		color: var(--color-on-red);
		padding: 1px 6px;
		font-weight: 750;
	}

	.spec-ticker-wrap {
		width: 100%;
		overflow: hidden;
		border-top: 2px solid var(--color-ink);
		border-bottom: 2px solid var(--color-ink);
		padding-block: 14px;
	}
	.spec-ticker-track {
		display: inline-block;
		white-space: nowrap;
		font-size: 1.65rem;
		font-weight: 780;
		letter-spacing: -0.02em;
		animation: tickerSlide 14s linear infinite;
	}
	.t-red { color: var(--color-red); }
	@keyframes tickerSlide {
		from { transform: translateX(0%); }
		to { transform: translateX(-50%); }
	}

	.specimen-foot {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: var(--spacing-s-2);
		flex-wrap: wrap;
		padding-top: var(--spacing-s-2);
		border-top: 1px solid var(--color-rule);
		font-size: 0.875rem;
		color: var(--color-ink-2);
	}
	.specimen-foot strong { color: var(--color-ink); font-weight: 750; }

	/* Speed Zones */
	.zones-list {
		list-style: none;
		border-top: 4px solid var(--color-ink);
	}

	.zone-row {
		display: grid;
		grid-template-columns: 18px 9.5rem minmax(0, 1fr);
		gap: var(--spacing-s-2);
		align-items: baseline;
		padding-block: var(--spacing-s-2);
		border-bottom: 2px solid var(--color-ink);
	}
	.zone-row:last-child { border-bottom: none; }

	.zone-box {
		width: 16px;
		height: 16px;
		border: 2px solid var(--color-ink);
		align-self: center;
	}
	.zone-box.current {
		background: var(--color-red);
		border-color: var(--color-red);
	}

	.zone-wpm {
		font-size: 1.125rem;
		font-weight: 820;
		font-feature-settings: "tnum";
		letter-spacing: -0.02em;
	}
	.zone-desc { color: var(--color-ink-2); }
	.zone-desc strong { color: var(--color-ink); font-weight: 750; }

	/* Free vs Plus Split */
	.pricing-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.18fr);
		border: 2px solid var(--color-ink);
	}
	.pricing-grid.single-col {
		grid-template-columns: minmax(0, 1fr);
	}

	.plan-free {
		background: var(--color-paper);
		color: var(--color-ink);
		padding: var(--spacing-s-3);
		border-right: 2px solid var(--color-ink);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: var(--spacing-s-3);
	}
	.pricing-grid.single-col .plan-free { border-right: none; }

	.plan-plus {
		background: #111314;
		color: #ecece6;
		padding: var(--spacing-s-3);
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: var(--spacing-s-3);
	}

	.plan-title {
		font-size: 1.75rem;
		font-weight: 830;
		line-height: 1;
		letter-spacing: -0.025em;
		font-variation-settings: "wdth" 86;
		margin-bottom: var(--spacing-s-1);
	}

	.plan-price-row {
		display: flex;
		align-items: baseline;
		gap: 10px;
		flex-wrap: wrap;
		padding-bottom: var(--spacing-s-2);
		border-bottom: 2px solid var(--color-rule);
	}
	.plan-plus .plan-price-row { border-bottom-color: #33383a; }

	.price-main {
		font-size: 3rem;
		font-weight: 840;
		line-height: 0.9;
		letter-spacing: -0.04em;
		font-variation-settings: "wdth" 110;
		font-feature-settings: "tnum";
	}

	.price-strike {
		font-size: 1.5rem;
		font-weight: 700;
		color: #8f8f88;
		text-decoration: line-through;
		text-decoration-thickness: 2px;
		text-decoration-color: #ff5a3c;
		font-feature-settings: "tnum";
	}

	.price-unit {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--color-ink-2);
	}
	.plan-plus .price-unit { color: #b9b9b2; }

	.promo-strip {
		background: #ff5a3c;
		color: #1a0703;
		padding: 8px 12px;
		margin-top: var(--spacing-s-2);
		font-size: 0.8125rem;
		font-weight: 800;
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}

	.plan-list {
		list-style: none;
		margin-top: var(--spacing-s-1);
	}
	.plan-list li {
		padding-block: 10px;
		border-bottom: 1px solid var(--color-rule);
		font-size: 0.9375rem;
		line-height: 1.4;
		color: var(--color-ink-2);
	}
	.plan-list li strong { color: var(--color-ink); font-weight: 750; }
	.plan-list li:last-child { border-bottom: none; }

	.plan-plus .plan-list li {
		border-bottom-color: #33383a;
		color: #b9b9b2;
	}
	.plan-plus .plan-list li strong { color: #ecece6; }

	.btn-plus {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		min-height: 52px;
		background: #ff5a3c;
		color: #1a0703;
		border: 2px solid #ff5a3c;
		padding: 0 24px;
		font-size: 1.125rem;
		font-weight: 820;
		text-decoration: none;
	}
	.btn-plus:hover {
		background: #ecece6;
		border-color: #ecece6;
		color: #111314;
	}

	.plan-footnote {
		font-size: 0.8125rem;
		color: #8f8f88;
		margin-top: 8px;
		line-height: 1.4;
	}

	@media (max-width: 720px) {
		.vermilion-grid {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--spacing-s-2);
		}
		.pricing-grid {
			grid-template-columns: minmax(0, 1fr);
		}
		.plan-free {
			border-right: none;
			border-bottom: 2px solid var(--color-ink);
		}
		.mode-tabs {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.mode-tab:nth-child(2) { border-right: none; }
		.mode-tab:nth-child(1),
		.mode-tab:nth-child(2) { border-bottom: 2px solid var(--color-ink); }
		.zone-row {
			grid-template-columns: 16px 7.5rem minmax(0, 1fr);
			gap: 10px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spec-ticker-track { animation: none; }
	}
</style>
