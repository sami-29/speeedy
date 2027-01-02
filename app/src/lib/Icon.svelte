<script lang="ts" module>
/**
 * Speeedy's own icons, drawn for it on a 24-unit grid with a 2px stroke (no icon set). Each
 * is a few plain strokes; the two transport marks are filled so they read at a glance.
 */
const ICONS = {
	back: { stroke: ["M19 12H5", "M11 18l-6-6 6-6"] },
	help: {
		stroke: [
			"M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.7",
			"M12 17h.01",
		],
		circle: [12, 12, 9],
	},
	settings: {
		stroke: ["M4 7h9", "M17 7h3", "M4 17h3", "M11 17h9"],
		rings: [
			[15, 7, 2],
			[9, 17, 2],
		],
	},
	focus: { stroke: ["M4 9V4h5", "M15 4h5v5", "M20 15v5h-5", "M9 20H4v-5"] },
	sound: {
		stroke: [
			"M4 9.5h3.5l5-4v13l-5-4H4z",
			"M16 9.2a4 4 0 0 1 0 5.6",
			"M18.6 6.6a7.7 7.7 0 0 1 0 10.8",
		],
	},
	muted: {
		stroke: ["M4 9.5h3.5l5-4v13l-5-4H4z", "M16 9.5l5 5", "M21 9.5l-5 5"],
	},
	play: {
		fill: "M8 5.5v13a.6.6 0 0 0 .9.5l10.4-6.5a.6.6 0 0 0 0-1L8.9 5a.6.6 0 0 0-.9.5z",
	},
	pause: { fill: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" },
	cards: {
		stroke: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h6v6h-6z"],
	},
	table: { stroke: ["M4 6h16", "M4 12h16", "M4 18h16"] },
	file: { stroke: ["M7 3h7l4 4v14H7z", "M14 3v4h4"] },
	edit: { stroke: ["M4 20l1-4L16 5l3 3L8 19z", "M14 7l3 3"] },
	highlight: {
		stroke: ["M15.5 4.5l4 4L9.5 18.5H5.5v-4z", "M13 7l4 4", "M4 21h16"],
	},
	trash: { stroke: ["M4 7h16", "M10 7V4h4v3", "M6 7l1 13h10l1-13"] },
	minus: { stroke: ["M6 12h12"] },
	plus: { stroke: ["M6 12h12", "M12 6v12"] },
	goto: { stroke: ["M14 5l5 5-5 5", "M19 10H9a5 5 0 0 0-5 5v4"] },
	paragraph_back: {
		stroke: [
			"M4 12h6",
			"M7 9l-3 3 3 3",
			"M17 6v12",
			"M20 6v12",
			"M20 6h-3a3 3 0 0 0 0 6",
		],
	},
	paragraph_forward: {
		stroke: [
			"M7 6v12",
			"M10 6v12",
			"M10 6H7a3 3 0 0 0 0 6",
			"M14 12h6",
			"M17 9l3 3-3 3",
		],
	},
	chapter_back: {
		stroke: ["M4 12h6", "M7 9l-3 3 3 3", "M14 5h6v14l-3-2.5L14 19z"],
	},
	chapter_forward: {
		stroke: ["M4 5h6v14l-3-2.5L4 19z", "M14 12h6", "M17 9l3 3-3 3"],
	},
	// Listening: the Voice button in RSVP.
	voice: {
		stroke: ["M4 17v-4a8 8 0 0 1 16 0v4", "M4 14h3v6H4z", "M17 14h3v6h-3z"],
	},
	// RSVP's focal word between its two short guides: the way back from Listen.
	rsvp: { stroke: ["M12 3v4", "M12 17v4", "M4 12h16"] },
	feedback: {
		stroke: [
			"M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4V5z",
			"M8 8h8",
			"M8 12h5",
		],
	},
} as const satisfies Record<
	string,
	{
		stroke?: readonly string[];
		fill?: string;
		circle?: readonly [number, number, number];
		rings?: readonly (readonly [number, number, number])[];
	}
>;

export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
let { name, size = 20 }: { name: IconName; size?: number } = $props();

const icon = $derived(ICONS[name]);
</script>

<svg
	class="icon"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="2"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	focusable="false"
>
	{#if "circle" in icon}
		<circle cx={icon.circle[0]} cy={icon.circle[1]} r={icon.circle[2]} />
	{/if}
	{#if "rings" in icon}
		{#each icon.rings as [cx, cy, r], i (i)}
			<circle {cx} {cy} {r} />
		{/each}
	{/if}
	{#if "stroke" in icon}
		{#each icon.stroke as d, i (i)}
			<path {d} />
		{/each}
	{/if}
	{#if "fill" in icon}
		<path d={icon.fill} fill="currentColor" stroke="none" />
	{/if}
</svg>

<style>
	.icon {
		flex: none;
		display: block;
	}
</style>
