import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { LAUNCH_DISCOUNT_UNTIL } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchLaunchOffer, withLaunchScript } from "../src/lib/launch-offer.ts";

// Ticket 136. Checkout stops giving the launch price at LAUNCH_DISCOUNT_UNTIL, and the
// prerendered home page and /plus must stop showing it at the same moment, on the same rule:
// open while now is before the end, closed at the end itself.
const END = Date.parse(LAUNCH_DISCOUNT_UNTIL);
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;

describe("the first-paint mark in app.html", () => {
	const html = withLaunchScript(
		readFileSync(new URL("../src/app.html", import.meta.url), "utf8"),
	);
	const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

	function markAt(now: number): string | undefined {
		const dataset: Record<string, string> = {};
		runInNewContext(script, {
			Date: { now: () => now, parse: Date.parse },
			localStorage: { getItem: () => null },
			sessionStorage: { getItem: () => null },
			matchMedia: () => ({ matches: false }),
			document: { documentElement: { dataset }, referrer: "" },
			location: { search: "", pathname: "/" },
			URLSearchParams,
		});
		return dataset.launch;
	}

	it("marks the offer open one second before the end", () => {
		expect(markAt(END - SECOND)).toBe("open");
	});

	it("leaves it unmarked at the end and one second after", () => {
		expect(markAt(END)).toBeUndefined();
		expect(markAt(END + SECOND)).toBeUndefined();
	});

	it("is filled with the shared end moment, not a typed date", () => {
		expect(html).not.toContain("/*speeedy-launch-offer*/");
		expect(html).toContain(String(END));
	});
});

describe("watchLaunchOffer", () => {
	let wake: EventTarget;
	let shown: boolean[];
	const show = (open: boolean) => shown.push(open);

	beforeEach(() => {
		wake = new EventTarget();
		shown = [];
	});
	afterEach(() => vi.useRealTimers());

	it("shows the offer one second before the end and hides it at the end", () => {
		vi.useFakeTimers({ now: END - SECOND });
		const stop = watchLaunchOffer(show, [wake]);
		expect(shown).toEqual([true]);
		vi.advanceTimersByTime(SECOND - 1);
		expect(shown.at(-1)).toBe(true);
		vi.advanceTimersByTime(1);
		expect(shown.at(-1)).toBe(false);
		stop();
	});

	it("never shows it on a page built before the end and opened at it or after", () => {
		for (const at of [END, END + SECOND]) {
			vi.useFakeTimers({ now: at });
			shown = [];
			const stop = watchLaunchOffer(show, [wake]);
			vi.advanceTimersByTime(DAY);
			expect(shown).toEqual([false]);
			stop();
		}
	});

	it("waits past the longest timer a browser keeps (about 24.8 days) without ending early", () => {
		vi.useFakeTimers({ now: END - 40 * DAY });
		const stop = watchLaunchOffer(show, [wake]);
		vi.advanceTimersByTime(40 * DAY - SECOND);
		expect(shown.every((open) => open)).toBe(true);
		// A capped wait wakes a handful of times, never in a loop.
		expect(shown.length).toBeLessThan(5);
		vi.advanceTimersByTime(SECOND);
		expect(shown.at(-1)).toBe(false);
		stop();
	});

	it("checks again when the page is seen again after the laptop slept past the end", () => {
		vi.useFakeTimers({ now: END - DAY });
		const stop = watchLaunchOffer(show, [wake]);
		expect(shown).toEqual([true]);
		// Asleep: the clock moves on and no timer runs.
		vi.setSystemTime(END + SECOND);
		expect(shown.at(-1)).toBe(true);
		wake.dispatchEvent(new Event("visibilitychange"));
		expect(shown.at(-1)).toBe(false);
		stop();
	});

	it("stops checking once stopped", () => {
		vi.useFakeTimers({ now: END - SECOND });
		const stop = watchLaunchOffer(show, [wake]);
		stop();
		vi.advanceTimersByTime(DAY);
		wake.dispatchEvent(new Event("visibilitychange"));
		expect(shown).toEqual([true]);
	});
});
