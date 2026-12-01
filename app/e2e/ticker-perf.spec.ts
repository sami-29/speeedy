import { expect, type Page, test } from "@playwright/test";

// The Ticker's frame budget on a mid-range phone: a phone's screen, with the processor
// slowed four times (Lighthouse's stand-in for one). The numbers are printed with the run.

const TEXT = Array.from(
	{ length: 120 },
	(_, p) =>
		`Paragraph ${p} opens here, and the reader carries on through a plain sentence of ordinary words. Another one follows it (with an aside), then stops.`,
).join("\n\n");

const SECONDS = 6;
/** One frame at 60 frames a second, in milliseconds. */
const FRAME_MS = 1000 / 60;

test.use({
	viewport: { width: 390, height: 844 },
	deviceScaleFactor: 3,
	isMobile: true,
	hasTouch: true,
});

async function openPlaying(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await page.getByRole("button", { name: "Pause", exact: true }).click();
	await page
		.getByRole("group", { name: "Reading Mode" })
		.getByRole("button", { name: "Ticker" })
		.click();
	await expect(page.getByTestId("ticker")).toBeVisible();
	const slider = page.getByRole("slider", { name: "Reading speed" });
	// Fast, so that several paragraphs come onto the line while it is measured.
	await slider.press("End");
	await page.getByRole("button", { name: "Play" }).click();
	// The focus state: the line is all that is on screen, so what is counted is its own.
	await page.keyboard.press("f");
	await expect(page.locator("html")).toHaveAttribute("data-focus", "on");
}

test("holds 60 frames a second while it scrolls, laying out once per block", async ({
	page,
}) => {
	await openPlaying(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
	await cdp.send("Performance.enable");
	// Let the first runs be laid out and the faces load.
	await page.waitForTimeout(1500);

	const metrics = async () => {
		const { metrics } = await cdp.send("Performance.getMetrics");
		return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
	};
	const before = await metrics();
	const frames = await page.evaluate(async (seconds) => {
		const deltas: number[] = [];
		const strip = document.querySelector('[data-testid="ticker-strip"]');
		let runs = 0;
		let words = 0;
		const added = new MutationObserver((records) => {
			for (const record of records) runs += record.addedNodes.length;
		});
		if (strip) added.observe(strip, { childList: true });
		const marked = new MutationObserver((records) => {
			for (const record of records) {
				const word = record.target as HTMLElement;
				if (word.dataset.state === "now") words += 1;
			}
		});
		if (strip) {
			marked.observe(strip, {
				subtree: true,
				attributeFilter: ["data-state"],
			});
		}
		await new Promise<void>((done) => {
			let last = performance.now();
			const end = last + seconds * 1000;
			const frame = (at: number) => {
				deltas.push(at - last);
				last = at;
				if (at < end) requestAnimationFrame(frame);
				else done();
			};
			requestAnimationFrame(frame);
		});
		added.disconnect();
		marked.disconnect();
		return { deltas: deltas.slice(1), runs, words };
	}, SECONDS);
	const after = await metrics();

	const spent = (name: string) => (after[name] ?? 0) - (before[name] ?? 0);
	const sorted = [...frames.deltas].sort((a, b) => a - b);
	const at = (share: number) =>
		sorted[Math.floor(share * (sorted.length - 1))] ?? 0;
	const report = {
		frames: sorted.length,
		medianMs: at(0.5),
		p95Ms: at(0.95),
		worstMs: at(1),
		// Main-thread work per frame: script, style, layout, paint and the rest.
		busyMsPerFrame: (spent("TaskDuration") * 1000) / sorted.length,
		scriptMsPerFrame: (spent("ScriptDuration") * 1000) / sorted.length,
		layouts: spent("LayoutCount"),
		runsAdded: frames.runs,
		wordsRead: frames.words,
	};
	console.log(`ticker frame budget: ${JSON.stringify(report)}`);
	test.info().annotations.push({
		type: "ticker frame budget",
		description: JSON.stringify(report),
	});

	// It scrolled through many words.
	expect(report.wordsRead).toBeGreaterThan(30);
	// A layout or two for each run that comes onto the line (one to read it, one to place
	// it), never one per word or per frame.
	expect(report.layouts).toBeLessThanOrEqual(report.runsAdded * 3 + 5);
	expect(report.layouts).toBeLessThan(report.wordsRead / 2);
	// The work fits the frame with a quarter to spare (measured: 2.5 ms alone, 7 ms with
	// other tests loading the machine), and the typical frame is on time.
	expect(report.busyMsPerFrame).toBeLessThan(FRAME_MS * 0.75);
	expect(report.medianMs).toBeLessThan(FRAME_MS * 1.2);
});
