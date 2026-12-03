import type { NoiseKind } from "./noise.ts";

/** The noise colours, synthesized on the device. */
const NOISE_BEDS = [
	"white",
	"pink",
	"brown",
] as const satisfies readonly NoiseKind[];

/** The beds that are recordings, each with a synthesized stand-in (`stand-ins.ts`). */
export const RECORDED_BEDS = ["rain", "cafe", "fire"] as const;
export type RecordedBedId = (typeof RECORDED_BEDS)[number];

/** Every Ambient Bed, in the order they are listed and kept. Any of them can be layered. */
export const BED_IDS = [...NOISE_BEDS, ...RECORDED_BEDS] as const;
export type BedId = (typeof BED_IDS)[number];

export const isRecordedBed = (bed: BedId): bed is RecordedBedId =>
	(RECORDED_BEDS as readonly string[]).includes(bed);

/**
 * A recorded bed as Speeedy ships it, in `static/audio/beds` (AAC in MP4, which every
 * Safari decodes). The file holds one seamless loop with a second of that loop on either
 * side, so it repeats from `loopStart` for `loopSeconds` without a seam, whether or not a
 * decoder trims the codec's priming samples. A changed file needs a new `BED_CACHE` name.
 */
export type Recording = {
	url: string;
	loopStart: number;
	loopSeconds: number;
	/** Who recorded it, as Sound settings credits them. Each is CC0 on freesound.org. */
	credit: { title: string; author: string; freesound: number };
};

export const RECORDINGS: Record<RecordedBedId, Recording> = {
	// The whole 48 s source, its end crossfaded into its start.
	rain: {
		url: "/audio/beds/rain.m4a",
		loopStart: 1,
		loopSeconds: 2_028_544 / 44_100,
		credit: {
			title: "Rain from Indoors - Perfect loop",
			author: "samesamesame",
			freesound: 242_889,
		},
	},
	// 4:50 to 6:05 of the 6:20 source, crossfaded over three seconds.
	cafe: {
		url: "/audio/beds/cafe.m4a",
		loopStart: 1,
		loopSeconds: 3_599_360 / 48_000,
		credit: { title: "Ambience-cafe001", author: "samyi", freesound: 382_314 },
	},
	// The whole 35 s source, its end crossfaded into its start.
	fire: {
		url: "/audio/beds/fire.m4a",
		loopStart: 1,
		loopSeconds: 1_607_680 / 48_000,
		credit: {
			title: "Crackling Flames (loop)",
			author: "NickTayloe",
			freesound: 813_328,
		},
	},
};
