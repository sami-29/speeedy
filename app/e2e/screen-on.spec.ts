import { expect, type Page, test } from "@playwright/test";

// The screen stays on while a text plays. Headless Chromium has a wake lock but no screen to
// hold, so navigator.wakeLock is a stand-in that counts what is held and can refuse. Whether a
// real phone's screen stays lit is a check by hand.

type Wake = { held: number; requests: number; refuse: boolean };

async function stubWakeLock(page: Page) {
	await page.addInitScript(() => {
		const wake: Wake = { held: 0, requests: 0, refuse: false };
		(window as unknown as { __wake: Wake }).__wake = wake;
		Object.defineProperty(navigator, "wakeLock", {
			configurable: true,
			value: {
				async request(type: string) {
					if (type !== "screen") throw new Error("not a screen lock");
					wake.requests += 1;
					if (wake.refuse)
						throw new DOMException("low battery", "NotAllowedError");
					wake.held += 1;
					const sentinel = new EventTarget() as EventTarget & {
						release(): Promise<void>;
					};
					let released = false;
					sentinel.release = async () => {
						if (released) return;
						released = true;
						wake.held -= 1;
						sentinel.dispatchEvent(new Event("release"));
					};
					return sentinel;
				},
			},
		});
	});
}

const held = (page: Page) =>
	page.evaluate(() => (window as unknown as { __wake: Wake }).__wake.held);

const setVisibility = (page: Page, state: "hidden" | "visible") =>
	page.evaluate((next) => {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => next,
		});
		document.dispatchEvent(new Event("visibilitychange"));
	}, state);

const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

const TEXT = Array.from({ length: 600 }, (_, i) => `w${i + 1}`).join(" ");

test("the screen is held while a text plays and let go on pause, a hidden tab and a refusal", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("console", (message) => {
		// A missing static file is not about the lock.
		if (
			message.type() === "error" &&
			!/Failed to load resource/.test(message.text())
		)
			errors.push(message.text());
	});
	page.on("pageerror", (error) => errors.push(error.message));
	await stubWakeLock(page);
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await button(page, "Start").click();
	await expect(page.getByTestId("word")).toHaveText(/\S/, { timeout: 15_000 });
	await expect.poll(() => held(page)).toBe(0);

	await button(page, "Play").click();
	await expect.poll(() => held(page)).toBe(1);

	await button(page, "Pause").click();
	await expect.poll(() => held(page)).toBe(0);

	// A quick play then pause never leaves it held.
	await button(page, "Play").click();
	await button(page, "Pause").click();
	await page.waitForTimeout(300);
	expect(await held(page)).toBe(0);

	// A hidden tab pauses RSVP and lets go; coming back keeps it paused and unheld.
	await button(page, "Play").click();
	await expect.poll(() => held(page)).toBe(1);
	await setVisibility(page, "hidden");
	await expect.poll(() => held(page)).toBe(0);
	await setVisibility(page, "visible");
	await page.waitForTimeout(300);
	expect(await held(page)).toBe(0);

	// Playing again after the return holds it again.
	await button(page, "Play").click();
	await expect.poll(() => held(page)).toBe(1);
	await button(page, "Pause").click();
	await expect.poll(() => held(page)).toBe(0);

	// A refusal changes nothing the reader sees: reading goes on, with no error.
	await page.evaluate(() => {
		(window as unknown as { __wake: Wake }).__wake.refuse = true;
	});
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(
				() => (window as unknown as { __wake: Wake }).__wake.requests,
			),
		)
		.toBeGreaterThan(3);
	expect(await held(page)).toBe(0);
	expect(errors).toEqual([]);
});
