import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("uses the same sideways breakpoint throughout the reader", () => {
	const sideways = "(640px <= width < 1000px) and (max-height: 480px)";
	for (const [component, count] of Object.entries({
		ReaderShell: 3,
		WordStage: 1,
		PacerView: 1,
		TickerView: 1,
		WpmSlider: 2,
		SpeedZones: 1,
	})) {
		const source = readFileSync(
			new URL(`../src/lib/reader/${component}.svelte`, import.meta.url),
			"utf8",
		);
		expect(source.split(sideways).length - 1, component).toBe(count);
	}
});
