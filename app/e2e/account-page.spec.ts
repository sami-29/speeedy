import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { fakeApi } from "./fake-api.ts";
import { openHydrated } from "./hydrated.ts";

// Ticket 47: the Account section on /account, above the reading Profile. The Worker does not
// run under `vite preview`, so each test answers `/api/*` itself.

const EMAIL = "canary.reader@example.com";
const DAY = Date.UTC(2026, 11, 7, 9, 0);
const HERE = { id: "here", surface: "web", lastUsedAt: DAY, current: true };
const PHONE = {
	id: "phone",
	surface: "twa",
	lastUsedAt: DAY - 1,
	current: false,
};
const account = (email = EMAIL, signIns = [HERE, PHONE]) =>
	[200, { email, signIns }] as [number, unknown];
const OK: [number, unknown] = [200, { ok: true }];

const section = (page: Page) => page.getByRole("region", { name: "Account" });
const signInItem = (page: Page, name: string) =>
	section(page).getByRole("listitem").filter({ hasText: name });

/** What the app keeps in this browser's storage, to show signing out leaves it. */
const deviceData = (page: Page) =>
	page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));

test.describe("the Account section (ticket 47)", () => {
	test("shows Voice Hours and the billing reset date", async ({ page }) => {
		await fakeApi(page, "/api/auth/sign-ins", account());
		await fakeApi(page, "/api/voice/usage", [
			200,
			{
				usedSeconds: 44640,
				limitSeconds: 72000,
				periodKey: "sub:1796256000000",
			},
		]);
		await openHydrated(page, "/account");
		await expect(section(page)).toContainText("Voice Hours");
		await expect(section(page)).toContainText(
			"12.4 of 20 h used · resets 3 Dec",
		);
	});

	test("is absent for a reader who is not signed in, and the Profile still shows", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", [401, { error: "signed_out" }]);
		await openHydrated(page, "/account");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(section(page)).toHaveCount(0);
	});

	test("lists where the Account is signed in, marking this device", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", account());
		await openHydrated(page, "/account");
		await expect(section(page)).toContainText(EMAIL);
		await expect(signInItem(page, "Browser")).toContainText("This device");
		await expect(signInItem(page, "Android app")).not.toContainText(
			"This device",
		);
	});

	test("signs another device out and lists the rest", async ({ page }) => {
		await fakeApi(
			page,
			"/api/auth/sign-ins",
			account(),
			account(EMAIL, [HERE]),
		);
		const bodies = await fakeApi(page, "/api/auth/sign-out", OK);
		await openHydrated(page, "/account");
		await signInItem(page, "Android app")
			.getByRole("button", { name: "Sign out" })
			.click();
		await expect(signInItem(page, "Android app")).toHaveCount(0);
		expect(bodies).toEqual([{ id: "phone" }]);
	});

	for (const [label, path, button] of [
		["this device", "/api/auth/sign-out", "Sign out"],
		["everywhere", "/api/auth/sign-out-everywhere", "Sign out everywhere"],
	] as const) {
		test(`signs out ${label} and leaves the device's data as it was`, async ({
			page,
		}) => {
			await fakeApi(page, "/api/auth/sign-ins", account());
			const bodies = await fakeApi(page, path, OK);
			await openHydrated(page, "/account");
			await expect(section(page)).toBeVisible();
			const before = await deviceData(page);
			const scope =
				label === "this device" ? signInItem(page, "Browser") : section(page);
			await scope.getByRole("button", { name: button, exact: true }).click();
			await expect(
				page.getByRole("status").filter({ hasText: "Signed out." }),
			).toHaveText(
				"Signed out. Your Library and settings stay on this device.",
			);
			await expect(section(page)).toHaveCount(0);
			// Nothing removed or changed; the app's own background work may add keys.
			expect(await deviceData(page)).toMatchObject(before);
			expect(bodies).toEqual([{}]);
		});
	}

	test("changes the email address with a code sent to the new one", async ({
		page,
	}) => {
		const NEW = "moved.reader@example.com";
		await fakeApi(page, "/api/auth/sign-ins", account(), account(NEW, [HERE]));
		const asked = await fakeApi(page, "/api/auth/email-code", OK);
		const confirmed = await fakeApi(page, "/api/auth/email-verify", OK);
		await openHydrated(page, "/account");
		await section(page).getByText("Change email").click();
		await section(page).getByLabel("New email address").fill(NEW);
		await section(page).getByRole("button", { name: "Send code" }).click();
		await expect(section(page).getByRole("status")).toContainText(
			`We sent a code to ${NEW}`,
		);
		await section(page).getByLabel("6-digit code").fill("123456");
		await section(page)
			.getByRole("button", { name: "Confirm new email" })
			.click();
		await expect(section(page).getByRole("status")).toContainText(
			`This Account's email is now ${NEW}.`,
		);
		await expect(section(page).getByRole("status")).toContainText(
			"Your old address got a link that can undo this for 7 days.",
		);
		await expect(signInItem(page, "Android app")).toHaveCount(0);
		expect(asked).toEqual([{ email: NEW }]);
		expect(confirmed).toEqual([{ email: NEW, code: "123456" }]);
	});

	// Ticket 137: the change went through, and only the read after it failed.
	test("keeps the page after signing a device out when the next read fails", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", account(), [500, {}]);
		await fakeApi(page, "/api/auth/sign-out", OK);
		await openHydrated(page, "/account");
		await signInItem(page, "Android app")
			.getByRole("button", { name: "Sign out" })
			.click();
		await expect(signInItem(page, "Android app")).toHaveCount(0);
		await expect(signInItem(page, "Browser")).toBeVisible();
		await expect(page.getByTestId("account-state")).toHaveCount(0);
	});

	test("shows the new email address when the next read fails", async ({
		page,
	}) => {
		const NEW = "moved.reader@example.com";
		await fakeApi(page, "/api/auth/sign-ins", account(), [500, {}]);
		await fakeApi(page, "/api/auth/email-code", OK);
		await fakeApi(page, "/api/auth/email-verify", OK);
		await openHydrated(page, "/account");
		await section(page).getByText("Change email").click();
		await section(page).getByLabel("New email address").fill(NEW);
		await section(page).getByRole("button", { name: "Send code" }).click();
		await section(page).getByLabel("6-digit code").fill("123456");
		await section(page)
			.getByRole("button", { name: "Confirm new email" })
			.click();
		await expect(section(page)).toContainText(`Signed in as ${NEW}.`);
		// The server signs every other device out with the change.
		await expect(signInItem(page, "Android app")).toHaveCount(0);
		await expect(signInItem(page, "Browser")).toBeVisible();
	});

	test("says when another Account took the new address before the code was entered", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", account());
		await fakeApi(page, "/api/auth/email-code", [200, { ok: true }]);
		await fakeApi(page, "/api/auth/email-verify", [
			409,
			{ error: "email_taken" },
		]);
		await openHydrated(page, "/account");
		await section(page).getByText("Change email").click();
		await section(page)
			.getByLabel("New email address")
			.fill("taken@example.com");
		await section(page).getByRole("button", { name: "Send code" }).click();
		await section(page).getByLabel("6-digit code").fill("123456");
		await section(page)
			.getByRole("button", { name: "Confirm new email" })
			.click();
		await expect(section(page).getByRole("alert")).toHaveText(
			"Another Account uses that address.",
		);
	});

	test("opens the billing portal on the web", async ({ page }) => {
		const PORTAL = "https://sandbox.polar.sh/speeedy/portal?token=t";
		await fakeApi(page, "/api/auth/sign-ins", account());
		await fakeApi(page, "/api/billing/portal", [200, { url: PORTAL }]);
		await page.route("https://sandbox.polar.sh/**", (route) =>
			route.fulfill({ contentType: "text/html", body: "<title>Polar</title>" }),
		);
		await openHydrated(page, "/account");
		await section(page).getByRole("button", { name: "Manage billing" }).click();
		await expect(page).toHaveURL(PORTAL);
	});

	test("says so when the Account never subscribed", async ({ page }) => {
		await fakeApi(page, "/api/auth/sign-ins", account());
		await fakeApi(page, "/api/billing/portal", [
			404,
			{ error: "no_subscription" },
		]);
		await openHydrated(page, "/account");
		await section(page).getByRole("button", { name: "Manage billing" }).click();
		await expect(section(page).getByRole("alert")).toHaveText(
			"This Account has no subscription.",
		);
	});

	test("offers no billing in the Android app", async ({ page }) => {
		await page.addInitScript(() => sessionStorage.setItem("speeedy:twa", "1"));
		await fakeApi(page, "/api/auth/sign-ins", account());
		await openHydrated(page, "/account");
		await expect(section(page)).toContainText(EMAIL);
		await expect(
			section(page).getByRole("button", { name: "Manage billing" }),
		).toHaveCount(0);
	});

	test("passes axe", async ({ page }) => {
		await fakeApi(page, "/api/auth/sign-ins", account());
		await openHydrated(page, "/account");
		await expect(section(page)).toBeVisible();
		await section(page).getByText("Change email").click();
		const results = await new AxeBuilder({ page }).analyze();
		expect(results.violations).toEqual([]);
	});
});

test.describe("the Account when the server fails (ticket 137)", () => {
	const state = (page: Page) => page.getByTestId("account-state");
	const tryAgain = (page: Page) =>
		state(page).getByRole("button", { name: "Try again" });
	const FAILED = "Couldn't reach Speeedy to show your Account.";
	const signInLink = (page: Page) =>
		page.getByRole("main").getByRole("link", { name: "Sign in", exact: true });

	/** Answers `path` in turn; an answer with `wait` is held that long first. */
	async function answerInTurn(
		page: Page,
		path: string,
		answers: { status: number; body: unknown; wait?: number }[],
	) {
		let calls = 0;
		await page.route(`**${path}`, async (route) => {
			const answer = answers[Math.min(calls++, answers.length - 1)];
			if (answer?.wait) await page.waitForTimeout(answer.wait);
			// A newer read aborts this one: its answer has nowhere to go.
			await route
				.fulfill({
					status: answer?.status ?? 500,
					contentType: "application/json",
					body: JSON.stringify(answer?.body ?? {}),
				})
				.catch(() => undefined);
		});
		return () => calls;
	}

	test("says so with Try again, never as signed out, then recovers", async ({
		page,
	}) => {
		const [status, body] = account();
		await answerInTurn(page, "/api/auth/sign-ins", [
			{ status: 500, body: {} },
			{ status, body },
		]);
		const usage = await fakeApi(page, "/api/voice/usage", [
			200,
			{ usedSeconds: 0, limitSeconds: 72000, periodKey: "sub:1796256000000" },
		]);
		await openHydrated(page, "/account");
		await expect(state(page)).toContainText(FAILED);
		await expect(signInLink(page)).toHaveCount(0);
		await expect(section(page)).toHaveCount(0);
		// The Profile above is drawn as before.
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await tryAgain(page).focus();
		await page.keyboard.press("Enter");
		await expect(section(page)).toContainText(EMAIL);
		await expect(state(page)).toHaveCount(0);
		await expect(
			section(page).getByRole("heading", { name: "Account" }),
		).toBeFocused();
		await expect.poll(() => usage.length).toBe(1);
	});

	test("keeps focus on Try again when it fails again, and drops a slow older answer", async ({
		page,
	}) => {
		const [status, body] = account();
		const calls = await answerInTurn(page, "/api/auth/sign-ins", [
			{ status: 500, body: {} },
			// The second read is overtaken by the third and would land after it, signed in.
			{ status, body, wait: 1500 },
			{ status: 429, body: { error: "rate_limited" } },
			{ status, body },
		]);
		await openHydrated(page, "/account");
		await tryAgain(page).focus();
		await page.keyboard.press("Enter");
		await expect.poll(calls).toBe(2);
		await page.keyboard.press("Enter");
		await expect.poll(calls).toBe(3);
		await expect(state(page)).toContainText(FAILED);
		await expect(tryAgain(page)).toBeFocused();
		await page.waitForTimeout(1700);
		await expect(state(page)).toContainText(FAILED);
		await expect(tryAgain(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(section(page)).toContainText(EMAIL);
	});

	test("says it is loading only when the answer is slow", async ({ page }) => {
		await page.addInitScript(() => {
			new MutationObserver(() => {
				if (document.body?.textContent?.includes("Loading your Account"))
					(window as never as { sawLoading: boolean }).sawLoading = true;
			}).observe(document, {
				childList: true,
				subtree: true,
				characterData: true,
			});
		});
		const [status, body] = account();
		const calls = await answerInTurn(page, "/api/auth/sign-ins", [
			{ status, body },
		]);
		await openHydrated(page, "/account");
		await expect(section(page)).toContainText(EMAIL);
		expect(calls()).toBe(1);
		expect(
			await page.evaluate(
				() => (window as never as { sawLoading?: boolean }).sawLoading,
			),
		).toBeFalsy();

		await page.unrouteAll();
		await answerInTurn(page, "/api/auth/sign-ins", [
			{ status, body, wait: 1500 },
		]);
		await openHydrated(page, "/account");
		await expect(state(page)).toHaveText("Loading your Account...");
		await expect(section(page)).toContainText(EMAIL);
		await expect(state(page)).toHaveCount(0);
	});

	test("a signed-out reader sees Sign in, not the failure", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", [401, { error: "signed_out" }]);
		await openHydrated(page, "/account");
		await expect(signInLink(page)).toBeVisible();
		await expect(state(page)).toHaveCount(0);
		await expect(page.getByText(FAILED)).toHaveCount(0);
	});

	test("Try again that finds the reader signed out moves focus to Sign in", async ({
		page,
	}) => {
		await fakeApi(
			page,
			"/api/auth/sign-ins",
			[500, {}],
			[401, { error: "signed_out" }],
		);
		await openHydrated(page, "/account");
		await tryAgain(page).focus();
		await page.keyboard.press("Enter");
		await expect(signInLink(page)).toBeFocused();
		await expect(state(page)).toHaveCount(0);
	});

	test("passes axe when it fails", async ({ page }) => {
		await fakeApi(page, "/api/auth/sign-ins", [500, {}]);
		await openHydrated(page, "/account");
		await expect(state(page)).toContainText(FAILED);
		const results = await new AxeBuilder({ page }).analyze();
		expect(results.violations).toEqual([]);
	});
});
