import { expect, type Page, test } from "@playwright/test";
import { settled } from "./motion.ts";

const TEXT = Array.from(
	{ length: 120 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

async function openPaused(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(TEXT);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await settled(page);
}

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 320, height: 568 },
]) {
	test(`mobile paused .controls have zero bounding-box overlap at ${viewport.width}×${viewport.height}`, async ({
		page,
	}) => {
		await page.setViewportSize(viewport);
		await openPaused(page);

		const layout = await page.evaluate(() => {
			const controls = document.querySelector('[data-testid="controls"]');
			if (!controls) throw new Error("Missing controls");

			const targets = [
				...controls.querySelectorAll(
					'button, [role="slider"], [data-testid="time-left"], [data-testid="word-count"]',
				),
			].map((el) => {
				const rect = el.getBoundingClientRect();
				return {
					label:
						el.getAttribute("aria-label") ||
						el.getAttribute("data-testid") ||
						el.textContent?.trim() ||
						el.tagName,
					left: rect.left,
					right: rect.right,
					top: rect.top,
					bottom: rect.bottom,
					width: rect.width,
					height: rect.height,
				};
			});

			const overlaps: string[] = [];
			for (let i = 0; i < targets.length; i++) {
				const a = targets[i];
				if (!a) continue;
				for (let j = i + 1; j < targets.length; j++) {
					const b = targets[j];
					if (!b) continue;
					const xOverlap =
						Math.min(a.right, b.right) - Math.max(a.left, b.left);
					const yOverlap =
						Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
					// Adjacent segment borders can touch cleanly, so only >0.5px counts as overlap.
					if (xOverlap > 0.5 && yOverlap > 0.5) {
						overlaps.push(
							`${a.label} (${a.left.toFixed(1)}..${a.right.toFixed(1)}, ${a.top.toFixed(1)}..${a.bottom.toFixed(1)}) overlaps ${b.label} (${b.left.toFixed(1)}..${b.right.toFixed(1)}, ${b.top.toFixed(1)}..${b.bottom.toFixed(1)})`,
						);
					}
				}
			}

			const zones = controls.querySelector(".zones")?.getBoundingClientRect();
			const more = controls.querySelector(".more")?.getBoundingClientRect();

			return {
				count: targets.length,
				allVisible: targets.every((t) => t.width > 0 && t.height > 0),
				overlaps,
				zonesBottom: zones?.bottom ?? 0,
				moreTop: more?.top ?? 0,
				scrollX:
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
				scrollY:
					document.documentElement.scrollHeight -
					document.documentElement.clientHeight,
			};
		});

		expect(layout.count).toBeGreaterThanOrEqual(12);
		expect(layout.allVisible).toBe(true);
		expect(layout.overlaps).toEqual([]);
		expect(layout.zonesBottom).toBeLessThanOrEqual(layout.moreTop + 0.5);
		expect(layout.scrollX).toBeLessThanOrEqual(0);
		expect(layout.scrollY).toBeLessThanOrEqual(0);
	});
}

test("Go to and Feedback use 2px-stroke icons with accessible labels and token-styled tooltips", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openPaused(page);

	const goTo = page.getByRole("button", { name: "Go to", exact: true });
	const feedback = page.getByRole("button", {
		name: "Send feedback",
		exact: true,
	});
	const mute = page.getByRole("button", { name: "Mute sounds", exact: true });

	await expect(goTo.locator("svg")).toBeVisible();
	await expect(feedback.locator("svg")).toBeVisible();
	await expect(goTo.locator("svg")).toHaveAttribute("stroke-width", "2");
	await expect(feedback.locator("svg")).toHaveAttribute("stroke-width", "2");

	const goToTip = goTo.getByTestId("tooltip");
	const feedbackTip = feedback.getByTestId("tooltip");
	const muteTip = mute.getByTestId("tooltip");

	await expect(goToTip).toBeHidden();
	await expect(feedbackTip).toBeHidden();

	// Hover reveals token-styled flat tooltip without horizontal overflow.
	await goTo.hover();
	await expect(goToTip).toBeVisible();
	await expect(goToTip).toHaveText("Go to");

	const styles = await page.evaluate(() => {
		const tip = document.querySelector(
			'[aria-label="Go to"] [data-testid="tooltip"]',
		) as HTMLElement;
		const root = getComputedStyle(document.documentElement);
		const probe = document.createElement("div");
		probe.style.backgroundColor = "var(--color-ink)";
		probe.style.color = "var(--color-paper)";
		probe.style.borderRadius = "var(--radius-control)";
		document.body.append(probe);
		const expected = getComputedStyle(probe);
		const actual = getComputedStyle(tip);
		const result = {
			bg: actual.backgroundColor,
			expectedBg: expected.backgroundColor,
			color: actual.color,
			expectedColor: expected.color,
			radius: actual.borderRadius,
			expectedRadius: expected.borderRadius,
			shadow: actual.boxShadow,
			backdropFilter: actual.backdropFilter,
			inkToken: root.getPropertyValue("--color-ink").trim(),
		};
		probe.remove();
		return result;
	});

	expect(styles.inkToken).not.toBe("");
	expect(styles.bg).toBe(styles.expectedBg);
	expect(styles.color).toBe(styles.expectedColor);
	expect(styles.radius).toBe(styles.expectedRadius);
	expect(styles.shadow).toBe("none");
	expect(styles.backdropFilter).toBe("none");

	// Mouse click suppresses tooltip once pointer moves away (even if button stays focused).
	await mute.click();
	await page.mouse.move(10, 10);
	await expect(mute).toBeFocused();
	await expect(muteTip).toBeHidden();

	// Keyboard focus (:focus-visible) reveals tooltip.
	await page.keyboard.press("Tab");
	const focusBtn = page.getByRole("button", { name: "Focus", exact: true });
	await expect(focusBtn).toBeFocused();
	await expect(focusBtn.getByTestId("tooltip")).toBeVisible();

	// Playing hides tooltips at once, while the chrome is awake, and keeps them hidden.
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await mute.hover();
	await expect(page.locator("html")).toHaveAttribute("data-playing", "");
	await expect(muteTip).toBeHidden();
	await expect(page.locator("html")).toHaveAttribute(
		"data-reading",
		"playing",
		{ timeout: 5000 },
	);

	await expect(goToTip).toBeHidden();
	await expect(feedbackTip).toBeHidden();
	await expect(muteTip).toBeHidden();
});

test("tooltips stay hidden on coarse-pointer touch devices", async ({
	browser,
}) => {
	const context = await browser.newContext({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
	});
	const page = await context.newPage();
	try {
		await openPaused(page);
		const isCoarse = await page.evaluate(
			() => window.matchMedia("(pointer: coarse)").matches,
		);
		expect(isCoarse).toBe(true);

		const goTo = page.getByRole("button", { name: "Go to", exact: true });
		await goTo.hover();
		await expect(goTo.getByTestId("tooltip")).toBeHidden();
	} finally {
		await context.close();
	}
});
