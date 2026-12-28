import { describe, expect, it } from "vitest";
import {
	AREA_LIMIT,
	chromaDistance,
	flashMasks,
	isRedTransition,
	isSaturatedRed,
	mostInASecond,
	redTransitionTimes,
	tooManyFlashes,
	transitionTimes,
	worstFieldArea,
} from "./flash-limits.ts";

// WCAG 2.2 "general flash and red flash thresholds", worked by hand. Times are in ms,
// luminance is WCAG relative luminance (0 black, 1 white).
const series = (...values: number[]) =>
	values.map((l, i) => ({ t: i * 100, l }));

describe("transitions of one point's luminance", () => {
	it("finds an increase and a decrease of a full black and white change", () => {
		expect(transitionTimes(series(0, 1, 0))).toEqual([100, 200]);
	});

	it("ignores changes under 10% of the maximum", () => {
		expect(transitionTimes(series(0.5, 0.55, 0.5, 0.55))).toEqual([]);
	});

	it("counts a change of exactly 10%", () => {
		expect(transitionTimes(series(0.2, 0.3))).toEqual([100]);
	});

	it("ignores changes whose darker state is 0.80 or brighter", () => {
		expect(transitionTimes(series(0.85, 1, 0.85))).toEqual([]);
		expect(transitionTimes(series(0.7, 0.9, 0.7))).toEqual([100, 200]);
	});

	it("measures a gradual change from peak to valley, not step by step", () => {
		// Steps of 0.05 rise to 0.15, then fall back: one increase and one decrease.
		expect(transitionTimes(series(0, 0.05, 0.1, 0.15, 0.05, 0))).toEqual([
			300, 500,
		]);
		expect(transitionTimes(series(0, 0.05, 0.1, 0.15, 0.2))).toEqual([400]);
	});

	it("does not split a change at a small reversal", () => {
		// 0 to 0.5, a dip of 0.05, then on to 1: still one increase.
		expect(transitionTimes(series(0, 0.5, 0.45, 1))).toEqual([300]);
	});

	it("times a change where it ends, not at the end of the plateau after it", () => {
		expect(transitionTimes(series(0, 1, 1, 1, 0))).toEqual([100, 400]);
		expect(transitionTimes(series(1, 0, 0, 0, 1))).toEqual([100, 400]);
	});

	it("times a change from a plateau where it ends", () => {
		expect(transitionTimes(series(0, 0, 0, 1, 0))).toEqual([300, 400]);
		expect(transitionTimes(series(1, 1, 1, 0, 1))).toEqual([300, 400]);
	});

	it("times a ramp with flat steps where it first reaches its peak", () => {
		expect(transitionTimes(series(0, 0.5, 0.5, 1, 1, 0))).toEqual([300, 500]);
	});

	it("fails seven quick transitions followed by a held value", () => {
		// 0, 1, 0, 1, 0, 1, 0, 1 at 100 ms, then 1 held for a second: seven transitions
		// between 100 and 700 ms.
		const burst = [
			...series(0, 1, 0, 1, 0, 1, 0, 1),
			...Array.from({ length: 10 }, (_, i) => ({ t: 800 + i * 100, l: 1 })),
		];
		expect(transitionTimes(burst)).toEqual([100, 200, 300, 400, 500, 600, 700]);
		expect(tooManyFlashes(transitionTimes(burst))).toBe(true);
	});
});

describe("more than three flashes in one second", () => {
	const every = (gap: number, count: number) =>
		Array.from({ length: count }, (_, i) => i * gap);

	it("allows six transitions, three flashes, in a second", () => {
		expect(tooManyFlashes(every(100, 6))).toBe(false);
	});

	it("fails seven transitions in a second", () => {
		expect(tooManyFlashes(every(100, 7))).toBe(true);
		expect(tooManyFlashes(every(160, 7))).toBe(true);
	});

	it("allows a change every 1/6 second: six fit in any one second", () => {
		expect(tooManyFlashes(every(1000 / 6, 20))).toBe(false);
	});

	it("counts the most transitions in any one second", () => {
		expect(mostInASecond([])).toBe(0);
		expect(mostInASecond(every(100, 15))).toBe(10);
		expect(mostInASecond([0, 2000, 2100, 2200])).toBe(3);
	});

	it("looks at every one-second window, not just from the start", () => {
		expect(tooManyFlashes([0, 2000, 2100, 2200, 2300, 2400, 2500, 2600])).toBe(
			true,
		);
	});
});

describe("saturated red", () => {
	it("is a red share of 0.8 or more in linear light", () => {
		expect(isSaturatedRed([255, 0, 0])).toBe(true);
		// #dc2626: 0.716 / (0.716 + 0.0185 + 0.0185) = 0.95.
		expect(isSaturatedRed([0xdc, 0x26, 0x26])).toBe(true);
		// #ff8080: 1 / (1 + 0.216 + 0.216) = 0.70.
		expect(isSaturatedRed([255, 128, 128])).toBe(false);
		expect(isSaturatedRed([0, 0, 0])).toBe(false);
		expect(isSaturatedRed([255, 255, 255])).toBe(false);
	});

	it("measures chromaticity in CIE 1976 u'v'", () => {
		// White (0.1978, 0.4683) to sRGB red (0.4507, 0.5229).
		expect(chromaDistance([255, 255, 255], [255, 0, 0])).toBeCloseTo(0.2587, 3);
		expect(chromaDistance([255, 0, 0], [0xdc, 0x26, 0x26])).toBeLessThan(0.05);
	});

	it("is a red transition to or from saturated red across more than 0.2", () => {
		expect(isRedTransition([255, 255, 255], [255, 0, 0])).toBe(true);
		expect(isRedTransition([255, 0, 0], [0xdc, 0x26, 0x26])).toBe(false);
		expect(isRedTransition([255, 255, 255], [128, 128, 128])).toBe(false);
		// Black has no chromaticity: counted, to be safe.
		expect(isRedTransition([0, 0, 0], [255, 0, 0])).toBe(true);
	});

	it("times each red transition", () => {
		const white = [255, 255, 255] as const;
		const red = [255, 0, 0] as const;
		const samples = [white, red, red, white, white].map((rgb, i) => ({
			t: i * 100,
			rgb,
		}));
		expect(redTransitionTimes(samples)).toEqual([100, 300]);
	});

	// Red fading in over white, as a word fades in: red shares 0.33, 0.53, 0.79, 0.96, 1.
	const white = [255, 255, 255] as const;
	const red = [255, 0, 0] as const;
	const black = [0, 0, 0] as const;
	const pink = [
		[255, 179, 179],
		[255, 102, 102],
		[255, 38, 38],
	] as const;
	const at = (...colours: (readonly [number, number, number])[]) =>
		colours.map((rgb, i) => ({ t: i * 100, rgb }));

	it("counts a gradual change from white to red and back, peak to valley", () => {
		expect(
			redTransitionTimes(
				at(white, ...pink, red, ...[...pink].reverse(), white),
			),
		).toEqual([400, 800]);
	});

	it("counts a gradual change from red to white and back", () => {
		expect(
			redTransitionTimes(at(red, ...[...pink].reverse(), white, ...pink, red)),
		).toEqual([400, 800]);
	});

	it("counts a gradual change between black and red, both ways", () => {
		const dim = [
			[77, 0, 0],
			[153, 0, 0],
		] as const;
		// Red share is 1 from the first red step: the change to red ends there.
		expect(
			redTransitionTimes(at(black, ...dim, red, ...[...dim].reverse(), black)),
		).toEqual([100, 600]);
		expect(
			redTransitionTimes(at(red, ...[...dim].reverse(), black, ...dim, red)),
		).toEqual([300, 400]);
	});

	it("does not split a ramp to red at a small wobble", () => {
		// Red share 0.79, back to 0.77, then on to red: still one change from white.
		const [light, mid, deep] = pink;
		expect(
			redTransitionTimes(at(white, light, mid, [255, 108, 108], deep, red)),
		).toEqual([500]);
	});

	it("ignores a ramp that never reaches saturated red", () => {
		const [light, mid] = pink;
		expect(redTransitionTimes(at(white, light, mid, light, white))).toEqual([]);
	});

	it("times a red transition where it ends, not at the end of a plateau", () => {
		expect(redTransitionTimes(at(white, red, red, red, white))).toEqual([
			100, 400,
		]);
	});
});

describe("the worst 10 degree field", () => {
	it("is a quarter of 341 x 256 CSS px", () => {
		expect(AREA_LIMIT).toBe(21_824);
	});

	it("counts the most flashing pixels in any 341 x 256 rectangle", () => {
		expect(worstFieldArea(new Uint8Array(400 * 300).fill(1), 400, 300)).toBe(
			87_296,
		);
	});

	it("takes the whole screen when it is smaller than the field", () => {
		expect(worstFieldArea(new Uint8Array(300 * 200).fill(1), 300, 200)).toBe(
			60_000,
		);
	});

	it("adds up every flashing pixel inside the rectangle", () => {
		// Two 100 x 100 squares 300 px apart: a field from x 0 holds the first whole and
		// 41 columns of the second.
		const width = 700;
		const mask = new Uint8Array(width * 300);
		for (let y = 0; y < 100; y++) {
			for (let x = 0; x < 100; x++) {
				mask[y * width + x] = 1;
				mask[y * width + x + 300] = 1;
			}
		}
		expect(worstFieldArea(mask, width, 300)).toBe(14_100);
	});
});

describe("flashing pixels over a run of frames", () => {
	// Two pixels side by side, ten frames a second for a second.
	const frames = (paint: (i: number) => number[]) =>
		Array.from({ length: 10 }, (_, i) => ({
			t: i * 100,
			data: Uint8ClampedArray.from(paint(i)),
		}));

	it("marks a pixel that flips from black to white every frame", () => {
		const masks = flashMasks(
			frames((i) => {
				const v = i % 2 ? 255 : 0;
				return [v, v, v, 255, 9, 9, 9, 255];
			}),
			2,
		);
		expect([...masks.general]).toEqual([1, 0]);
		expect([...masks.red]).toEqual([0, 0]);
	});

	it("marks a pixel that flips from white to saturated red every frame", () => {
		const masks = flashMasks(
			frames((i) => (i % 2 ? [255, 0, 0, 255] : [255, 255, 255, 255])),
			1,
		);
		expect([...masks.red]).toEqual([1]);
	});

	it("marks a pixel that fades between white and red in steps, eight times a second", () => {
		const ramp = [
			[255, 255, 255],
			[255, 179, 179],
			[255, 102, 102],
			[255, 38, 38],
			[255, 0, 0],
		];
		const steps = Array.from({ length: 8 }, (_, k) =>
			k % 2 ? [...ramp].reverse() : ramp,
		).flat();
		const masks = flashMasks(
			steps.map((rgb, i) => ({
				t: i * 25,
				data: Uint8ClampedArray.from([...rgb, 255]),
			})),
			1,
		);
		expect([...masks.red]).toEqual([1]);
	});

	it("leaves a pixel that flips only three times a second", () => {
		const masks = flashMasks(
			frames((i) => {
				const v = Math.floor(i / 2) % 2 ? 255 : 0;
				return [v, v, v, 255];
			}),
			1,
		);
		// Changes at 200, 400, 600 and 800 ms: four transitions, two flashes.
		expect([...masks.general]).toEqual([0]);
	});
});
