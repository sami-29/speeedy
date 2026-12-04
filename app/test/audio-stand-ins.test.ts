import { describe, expect, it } from "vitest";
import { RECORDED_BEDS } from "../src/lib/audio/beds.ts";
import { fillStandIn, STAND_INS } from "../src/lib/audio/stand-ins.ts";

const RATE = 8000;

/** The same numbers every run. */
function seeded() {
	let state = 1;
	return () => {
		state = (state * 48_271) % 2_147_483_647;
		return state / 2_147_483_647;
	};
}

describe("the synthesized stand-ins", () => {
	for (const bed of RECORDED_BEDS) {
		it(`makes every layer of ${bed}'s audible and in range`, () => {
			const { layers } = STAND_INS[bed];
			expect(layers.length).toBeGreaterThan(1);
			for (const layer of layers) {
				const data = new Float32Array(RATE * layer.seconds);
				fillStandIn(layer.source, data, RATE, seeded());
				let peak = 0;
				for (const sample of data) peak = Math.max(peak, Math.abs(sample));
				expect(peak, layer.source).toBeGreaterThan(0.01);
				expect(peak, layer.source).toBeLessThanOrEqual(1);
			}
		});
	}
});
