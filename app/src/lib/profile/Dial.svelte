<script lang="ts" module>
import type { Glyph, Mark } from "./catalog.ts";

/**
 * The playful marks, drawn for Speeedy on the app's 24-unit grid at a 2px stroke. Each
 * borrows from the reader: a line of text, the pivot's notch, a page, two scripts.
 */
const GLYPHS: Record<Glyph, readonly string[]> = {
	// Night owl: a crescent over one line of text.
	moon: ["M15.6 4.1A8 8 0 1 0 19.9 15 6.4 6.4 0 0 1 15.6 4.1Z", "M14 20.5h6"],
	// Early bird: the sun half up, the reader's notch standing over it.
	sunrise: ["M3 18h18", "M7 18a5 5 0 0 1 10 0", "M12 5.5v4"],
	// Long haul: an hourglass.
	hourglass: [
		"M6.5 3.5h11M6.5 20.5h11",
		"M8 3.5c0 5 8 5.5 8 8.5s-8 3.5-8 8.5M16 3.5c0 5-8 5.5-8 8.5s8 3.5 8 8.5",
	],
	// Second reading: one page laid over another.
	pages: ["M9 3.5h7.5L20 7v10.5", "M4 7.5h11.5v13H4Z", "M7 12h5.5M7 15.5h5.5"],
	// Two languages: a Latin A beside a Cyrillic Ya.
	scripts: [
		"M2.5 19 7 5.5 11.5 19M4.2 14.5h5.6",
		"M20.5 19V5.5h-3.6a3.6 3.6 0 0 0 0 7.2h3.6M17.4 12.7 14 19",
	],
	// Ten drills: the reader's focus notches round a line of words.
	notches: ["M12 3.5V8M12 16v4.5", "M3.5 12h4.5M10 12h4M16 12h4.5"],
};

/** The ticks round the disc, the pivot at twelve among them. */
const TICKS = 24;
const CENTRE = 32;

const angle = (i: number) => (i * 2 * Math.PI) / TICKS - Math.PI / 2;
const at = (r: number, i: number) => ({
	x: Number((CENTRE + r * Math.cos(angle(i))).toFixed(2)),
	y: Number((CENTRE + r * Math.sin(angle(i))).toFixed(2)),
});
const line = (i: number, inner: number, outer: number) => {
	const from = at(inner, i);
	const to = at(outer, i);
	return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
};

const RING = Array.from({ length: TICKS - 1 }, (_, n) => ({
	i: n + 1,
	...line(n + 1, 26.5, 30),
}));
const PIVOT = line(0, 23.5, 32);

export type { Mark };
</script>

<script lang="ts">
import { UNLOCK_HERO_S, UNLOCK_SWEEP_S, UNLOCK_TICKS } from "#lib/audio/sets.ts";

let {
	label,
	mark,
	progress,
	earned,
	size = 64,
	play = false,
}: {
	/** What a screen reader hears: "<name>, earned" or "<name>, locked". */
	label: string;
	mark: Mark;
	/** 0 to 1: a locked Dial lights its ticks in proportion. */
	progress: number;
	earned: boolean;
	size?: number;
	/** Run the unlock: the ticks light clockwise from the pivot, then the disc fills. */
	play?: boolean;
} = $props();

/** How long one tick takes to light, and the disc's fill, in ms. */
const TICK_MS = 80;
const FILL_MS = 420;
/** Where in the fill its one overshoot peaks: on the hero beat. */
const FILL_PEAK = 0.6;

const full = $derived(earned || play);
const lit = $derived(
	full
		? TICKS - 1
		: Math.round(Math.min(1, Math.max(0, progress)) * (TICKS - 1)),
);
const numeral = $derived("numeral" in mark ? mark.numeral : "");
const glyph = $derived("glyph" in mark ? GLYPHS[mark.glyph] : []);
const numeralSize = $derived([20, 18, 16, 14, 12][numeral.length] ?? 12);

let svg = $state<SVGSVGElement>();

// The unlock. Under reduced motion the Dial is drawn at its end and nothing moves.
$effect(() => {
	if (!play || !svg) return;
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	const running: Animation[] = [];
	const sweep = (UNLOCK_SWEEP_S * 1000) / (UNLOCK_TICKS - 1);
	for (const tick of svg.querySelectorAll<SVGLineElement>(".lit")) {
		running.push(
			tick.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: TICK_MS,
				delay: (Number(tick.dataset.i) - 1) * sweep,
				easing: "ease-out",
				fill: "backwards",
			}),
		);
	}
	for (const part of svg.querySelectorAll<SVGElement>(".fill")) {
		running.push(
			part.animate(
				[
					{ opacity: 0, transform: "scale(0.82)" },
					{ opacity: 1, transform: "scale(1.06)", offset: FILL_PEAK },
					{ opacity: 1, transform: "scale(1)" },
				],
				{
					duration: FILL_MS,
					delay: UNLOCK_HERO_S * 1000 - FILL_MS * FILL_PEAK,
					easing: "ease-out",
					fill: "backwards",
				},
			),
		);
	}
	// The locked mark stays until the fill covers it.
	for (const part of svg.querySelectorAll<SVGElement>(".mark:not(.fill)")) {
		running.push(
			part.animate(
				[{ opacity: 1 }, { opacity: 1, offset: FILL_PEAK }, { opacity: 0 }],
				{
					duration: FILL_MS,
					delay: UNLOCK_HERO_S * 1000 - FILL_MS * FILL_PEAK,
					fill: "backwards",
				},
			),
		);
	}
	return () => {
		for (const animation of running) animation.cancel();
	};
});
</script>

<svg
	bind:this={svg}
	class="dial"
	class:earned={full}
	class:playing={play}
	width={size}
	height={size}
	viewBox="0 0 64 64"
	role="img"
	aria-label={label}
>
	<g stroke-linecap="round">
		{#each RING as tick (tick.i)}
			<line class="off" x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2} />
			{#if tick.i <= lit}
				<line class="lit" data-i={tick.i} x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2} />
			{/if}
		{/each}
		<line class="pivot" x1={PIVOT.x1} y1={PIVOT.y1} x2={PIVOT.x2} y2={PIVOT.y2} />
	</g>

	<circle class="disc" cx="32" cy="32" r="21.5" />
	{#if full}
		<circle class="disc fill" cx="32" cy="32" r="21.5" />
	{/if}

	{#each full ? ["mark", "mark fill"] : ["mark"] as layer (layer)}
		{#if numeral}
			<text
				class={layer}
				x="32"
				y="32"
				text-anchor="middle"
				dominant-baseline="central"
				font-size={numeralSize}>{numeral}</text
			>
		{:else}
			<g
				class={layer}
				transform="translate(20 20)"
				fill="none"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				{#each glyph as d (d)}<path {d} />{/each}
			</g>
		{/if}
	{/each}
</svg>

<style>
	.dial {
		display: block;
		flex: none;
		overflow: visible;
	}

	line {
		stroke-width: 1.75;
	}

	.off {
		stroke: var(--color-rule);
	}

	/* The accent ink lifts the accent in dark, so a lit tick clears an unlit one. */
	.lit {
		stroke: var(--color-accent-ink);
	}

	/* Earned and at rest: the ring settles to a quiet scale, the disc carries the accent. */
	.earned:not(.playing) .lit {
		stroke: color-mix(in oklab, var(--color-accent) 40%, var(--color-rule));
	}

	.pivot {
		stroke: var(--color-red);
		stroke-width: 3.25;
	}

	.disc {
		fill: var(--color-paper);
		stroke: var(--color-rule);
		stroke-width: 1.5;
	}

	.disc.fill {
		fill: var(--color-accent);
		stroke: var(--color-accent);
	}

	.fill {
		transform-box: fill-box;
		transform-origin: center;
	}

	text.mark {
		fill: var(--color-ink-3);
		font-family: var(--font-sans);
		font-weight: 700;
		letter-spacing: -0.02em;
		font-variant-numeric: tabular-nums;
	}

	g.mark {
		stroke: var(--color-ink-3);
	}

	text.mark.fill {
		fill: var(--color-on-accent);
	}

	g.mark.fill {
		stroke: var(--color-on-accent);
	}

	/* The fill covers the locked mark: only the accent layer shows. */
	.earned text.mark:not(.fill),
	.earned g.mark:not(.fill) {
		opacity: 0;
	}
</style>
