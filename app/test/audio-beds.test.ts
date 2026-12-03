import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RECORDED_BEDS, RECORDINGS } from "../src/lib/audio/beds.ts";

const STATIC = join(import.meta.dirname, "..", "static");

/** A shipped recording, and how long its movie header says it plays. */
function shipped(url: string) {
	const path = join(STATIC, url);
	const bytes = readFileSync(path);
	const header = bytes.indexOf("mvhd");
	expect(bytes.toString("latin1", 4, 8)).toBe("ftyp");
	expect(header).toBeGreaterThan(0);
	const timescale = bytes.readUInt32BE(header + 16);
	const seconds = bytes.readUInt32BE(header + 20) / timescale;
	return { seconds, bytes: statSync(path).size };
}

describe("the recorded beds", () => {
	for (const bed of RECORDED_BEDS) {
		it(`ships ${bed} from Speeedy's own origin, a loop with room either side`, () => {
			const { url, loopStart, loopSeconds } = RECORDINGS[bed];
			expect(url).toBe(`/audio/beds/${bed}.m4a`);
			const file = shipped(url);
			expect(file.seconds).toBeCloseTo(loopSeconds + 2 * loopStart, 1);
			expect(loopStart).toBeGreaterThanOrEqual(0.5);
			expect(file.bytes).toBeLessThan(1_200_000);
		});
	}

	it("cuts the café to a loop of 60 to 90 seconds", () => {
		expect(RECORDINGS.cafe.loopSeconds).toBeGreaterThanOrEqual(60);
		expect(RECORDINGS.cafe.loopSeconds).toBeLessThanOrEqual(90);
	});

	it("credits each recording to its author", () => {
		expect(RECORDED_BEDS.map((bed) => RECORDINGS[bed].credit)).toEqual([
			{
				title: "Rain from Indoors - Perfect loop",
				author: "samesamesame",
				freesound: 242889,
			},
			{ title: "Ambience-cafe001", author: "samyi", freesound: 382314 },
			{
				title: "Crackling Flames (loop)",
				author: "NickTayloe",
				freesound: 813328,
			},
		]);
	});
});
