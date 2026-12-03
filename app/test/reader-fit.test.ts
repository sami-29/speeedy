import { describe, expect, it } from "vitest";
import { fitScale } from "../src/lib/reader/display/fit.ts";

// Widths are in px as measured on screen, at the scale the word is drawn at now.
describe("fitScale", () => {
	const roomy = { half: 195, pad: 8, stage: 390, chunk: false };

	it("leaves a word that fits its side at full size", () => {
		expect(
			fitScale({ ...roomy, scale: 1, before: 40, pivot: 20, after: 120 }),
		).toBe(1);
	});

	it("sets a word too long for its side smaller, so that side just fits", () => {
		// The after part and half the pivot need 300px; the side has 195 - 8 = 187.
		const scale = fitScale({
			...roomy,
			scale: 1,
			before: 60,
			pivot: 20,
			after: 290,
		});
		expect(scale).toBeLessThan(1);
		expect(scale * (290 + 10)).toBeLessThanOrEqual(187);
		expect(scale * (290 + 10)).toBeGreaterThan(186);
	});

	it("fits the longer side, whichever it is", () => {
		const left = fitScale({
			...roomy,
			scale: 1,
			before: 290,
			pivot: 20,
			after: 60,
		});
		const right = fitScale({
			...roomy,
			scale: 1,
			before: 60,
			pivot: 20,
			after: 290,
		});
		expect(left).toBe(right);
	});

	it("works from the size on screen, so a word already set smaller is not shrunk again", () => {
		const first = fitScale({
			...roomy,
			scale: 1,
			before: 60,
			pivot: 20,
			after: 290,
		});
		// The same word measured at that scale.
		const again = fitScale({
			...roomy,
			scale: first,
			before: 60 * first,
			pivot: 20 * first,
			after: 290 * first,
		});
		expect(again).toBeCloseTo(first, 3);
	});

	it("grows a shorter word back to full size, never past it", () => {
		expect(
			fitScale({ ...roomy, scale: 0.5, before: 10, pivot: 5, after: 30 }),
		).toBe(1);
	});

	it("lets a chunk run past the line to the right while the whole of it fits the stage", () => {
		// Before fits the left half; the whole flash is 340px of 374 room.
		expect(
			fitScale({
				...roomy,
				chunk: true,
				scale: 1,
				before: 30,
				pivot: 20,
				after: 290,
			}),
		).toBe(1);
	});

	it("sets a chunk wider than the stage smaller, until all of it fits", () => {
		const scale = fitScale({
			...roomy,
			chunk: true,
			scale: 1,
			before: 100,
			pivot: 20,
			after: 300,
		});
		expect(scale * 420).toBeLessThanOrEqual(374);
		expect(scale * 420).toBeGreaterThan(373);
	});

	it("keeps a chunk's before part on its side of the line", () => {
		const scale = fitScale({
			...roomy,
			chunk: true,
			scale: 1,
			before: 250,
			pivot: 20,
			after: 20,
		});
		expect(scale * (250 + 10)).toBeLessThanOrEqual(187);
	});

	it("draws nothing it cannot measure at a scale it cannot use", () => {
		expect(
			fitScale({ ...roomy, half: 0, scale: 1, before: 0, pivot: 0, after: 0 }),
		).toBe(1);
		expect(
			fitScale({ ...roomy, scale: 1, before: 0, pivot: 0, after: 0 }),
		).toBe(1);
	});
});
