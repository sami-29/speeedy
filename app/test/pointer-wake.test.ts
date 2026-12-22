import { describe, expect, it } from "vitest";
import { pointerWakes } from "../src/lib/reader/pointer-wake.ts";

describe("pointer wake guard", () => {
	it("does not wake on the first move, which only sets the point to measure from", () => {
		expect(pointerWakes(undefined, { x: 100, y: 100 })).toBe(false);
	});

	it("ignores movement of 3px or less on each axis, so desk vibration cannot flash the chrome", () => {
		const at = { x: 100, y: 100 };
		expect(pointerWakes(at, { x: 100, y: 100 })).toBe(false);
		expect(pointerWakes(at, { x: 103, y: 100 })).toBe(false);
		expect(pointerWakes(at, { x: 97, y: 100 })).toBe(false);
		expect(pointerWakes(at, { x: 100, y: 103 })).toBe(false);
		expect(pointerWakes(at, { x: 100, y: 97 })).toBe(false);
		expect(pointerWakes(at, { x: 103, y: 103 })).toBe(false);
		expect(pointerWakes(at, { x: 97, y: 97 })).toBe(false);
	});

	it("wakes when either axis moves more than 3px", () => {
		const at = { x: 100, y: 100 };
		expect(pointerWakes(at, { x: 104, y: 100 })).toBe(true);
		expect(pointerWakes(at, { x: 96, y: 100 })).toBe(true);
		expect(pointerWakes(at, { x: 100, y: 104 })).toBe(true);
		expect(pointerWakes(at, { x: 100, y: 96 })).toBe(true);
		expect(pointerWakes(at, { x: 103, y: 104 })).toBe(true);
		expect(pointerWakes(at, { x: 96, y: 97 })).toBe(true);
	});
});
