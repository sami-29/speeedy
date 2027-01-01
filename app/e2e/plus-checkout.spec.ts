import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { planSnapshot } from "@speeedy/contracts";
import { fakeApi } from "./fake-api.ts";
import { openHydrated } from "./hydrated.ts";
import { aiFlagsOn } from "./quiz-world.ts";

// Ticket 99: sign in by emailed code, tick 18+, go to Polar's checkout, come back with Plus.
// The Worker does not run under `vite preview`, so each test answers `/api/*` itself, and a
// stand-in replaces Cloudflare's Turnstile script. Which surfaces may see checkout is
// unit-tested (`plusOffer`): a test cannot give Chrome an android-app:// referrer.

const EMAIL = "canary.reader@example.com";
const POLAR = "https://sandbox.polar.sh/checkout/c1";

/** A Turnstile that passes at once and gives a fresh token after each reset. */
const FAKE_TURNSTILE = `
	let issued = 0;
	window.turnstile = {
		render(el, options) {
			window.__turnstileOptions = options;
			const widget = document.createElement("div");
			widget.style.width = options.size === "compact" ? "150px" : "300px";
			el.append(widget);
			setTimeout(() => options.callback("token-" + ++issued), 0);
			return "widget";
		},
		reset() {
			setTimeout(() => window.__turnstileOptions.callback("token-" + ++issued), 0);
		},
		remove() {},
	};
`;

async function fakeTurnstile(page: Page) {
	await page.route("https://challenges.cloudflare.com/**", (route) =>
		route.fulfill({ contentType: "text/javascript", body: FAKE_TURNSTILE }),
	);
}

const main = (page: Page) => page.getByRole("main");

/** The page itself, with no query: `/account/sign-in?next=/account/checkout` is not it. */
const atPage = (pathname: string) => (url: URL) =>
	url.pathname === pathname && url.search === "";

const sendButton = (page: Page) =>
	page.getByRole("button", { name: "Send code" });

async function sendCodeTo(page: Page, email = EMAIL) {
	await page.getByLabel("Email address").fill(email);
	await sendButton(page).click();
}

test.describe("signing in (ticket 99)", () => {
	test.beforeEach(async ({ page }) => {
		await fakeTurnstile(page);
	});

	test("signs in an existing Account without asking 18+ again, and returns to checkout", async ({
		page,
	}) => {
		const sent = await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		const verified = await fakeApi(page, "/api/auth/verify", [
			200,
			{ ok: true },
		]);
		await openHydrated(page, "/account/sign-in?next=/account/checkout");
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Sign in.",
		);
		await expect(main(page)).toContainText(/free Account/i);
		await expect(main(page)).toContainText(/free daily AI uses/i);
		await expect(main(page)).toContainText(/Reading never needs one/i);
		// Returning readers are never asked for the 18+ tick before or after the code.
		await expect(page.getByLabel("I am 18 or older")).toHaveCount(0);
		await sendCodeTo(page);
		await expect(main(page).getByRole("status")).toContainText(
			`We sent a code to ${EMAIL}`,
		);
		expect(sent).toEqual([{ email: EMAIL, turnstile: "token-1" }]);
		await page.getByLabel("6-digit code").fill("123456");
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(page).toHaveURL(atPage("/account/checkout"));
		expect(verified).toEqual([
			{ email: EMAIL, code: "123456", surface: "web" },
		]);
	});

	test("asks 18+ only after a right code with no Account yet, then sends the same code again", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		const verified = await fakeApi(
			page,
			"/api/auth/verify",
			[400, { error: "adult_required" }],
			[200, { ok: true }],
		);
		await openHydrated(page, "/account/sign-in?next=/account/checkout");
		await expect(page.getByLabel("I am 18 or older")).toHaveCount(0);
		await sendCodeTo(page);
		await page.getByLabel("6-digit code").fill("654321");
		await page.getByRole("button", { name: "Sign in", exact: true }).click();

		const adult = page.getByLabel("I am 18 or older");
		const makeAccount = page.getByRole("button", {
			name: "Make my Account",
			exact: true,
		});
		await expect(adult).toBeVisible();
		await expect(adult).not.toBeChecked();
		await expect(adult).toBeFocused();
		await expect(makeAccount).toBeDisabled();
		await adult.check();
		await expect(makeAccount).toBeEnabled();
		await makeAccount.click();
		await expect(page).toHaveURL(atPage("/account/checkout"));
		expect(verified).toEqual([
			{ email: EMAIL, code: "654321", surface: "web" },
			{ email: EMAIL, code: "654321", surface: "web", adult: true },
		]);
	});

	for (const width of [320, 390]) {
		test(`all sign-in steps fit at 200% text on a ${width}px phone (ticket 140)`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 844 });
			await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
			await fakeApi(page, "/api/auth/verify", [
				400,
				{ error: "adult_required" },
			]);
			await openHydrated(page, "/account/sign-in");
			await page.evaluate(async () => {
				document.documentElement.style.fontSize = "200%";
				await document.fonts.ready;
			});
			const pageWidth = () =>
				page.evaluate(() => document.documentElement.scrollWidth);
			await expect(sendButton(page)).toBeEnabled();
			expect.soft(await pageWidth(), "email").toBe(width);
			await sendCodeTo(page);
			await page.getByLabel("6-digit code").fill("123456");
			expect.soft(await pageWidth(), "code").toBe(width);
			await page.getByRole("button", { name: "Sign in", exact: true }).click();
			await expect(page.getByLabel("I am 18 or older")).toBeVisible();
			expect(await pageWidth(), "adult").toBe(width);
		});
	}

	test("asks the challenge for the sign-in action", async ({ page }) => {
		await openHydrated(page, "/account/sign-in");
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						(window as never as { __turnstileOptions?: { action: string } })
							.__turnstileOptions?.action,
				),
			)
			.toBe("sign-in");
	});

	test("goes only to Speeedy's own account pages after signing in", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		await fakeApi(page, "/api/auth/verify", [200, { ok: true }]);
		await openHydrated(page, "/account/sign-in?next=https://evil.example/");
		await sendCodeTo(page);
		await page.getByLabel("6-digit code").fill("123456");
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(page).toHaveURL(atPage("/account"));
	});

	test("says plainly why a code did not go out, with a fresh token for the next try", async ({
		page,
	}) => {
		const sent = await fakeApi(
			page,
			"/api/auth/code",
			[502, { error: "mail_failed" }],
			[429, { error: "rate_limited" }],
		);
		await openHydrated(page, "/account/sign-in");
		await sendCodeTo(page);
		await expect(page.getByRole("alert")).toHaveText(
			"The email didn't go out. Try again in a minute.",
		);
		await sendButton(page).click();
		await expect(page.getByRole("alert")).toHaveText(
			"Too many tries for now. Wait 15 minutes, then try again.",
		);
		expect(sent).toEqual([
			{ email: EMAIL, turnstile: "token-1" },
			{ email: EMAIL, turnstile: "token-2" },
		]);
	});

	test("says a wrong code apart from too many tries, and lets the reader start over", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		await fakeApi(
			page,
			"/api/auth/verify",
			[400, { error: "wrong_code" }],
			[429, { error: "rate_limited" }],
		);
		await openHydrated(page, "/account/sign-in");
		await sendCodeTo(page);
		const code = page.getByLabel("6-digit code");
		const signIn = page.getByRole("button", { name: "Sign in", exact: true });
		await code.fill("000000");
		await signIn.click();
		await expect(page.getByRole("alert")).toHaveText(
			"That code is wrong or has been used. Check the latest email, or send a new code.",
		);
		await signIn.click();
		await expect(page.getByRole("alert")).toHaveText(
			"Too many tries for now. Wait 15 minutes, then try again.",
		);
		await page
			.getByRole("button", { name: "Use another address or send a new code" })
			.click();
		await expect(main(page).getByLabel("Email address")).toHaveValue(EMAIL);
		await expect(code).toHaveCount(0);
	});

	test("signs in by keyboard alone, with focus where the next step is (ticket 137)", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		await fakeApi(
			page,
			"/api/auth/verify",
			[400, { error: "wrong_code" }],
			[200, { ok: true }],
		);
		await openHydrated(page, "/account/sign-in");
		const email = main(page).getByLabel("Email address");
		const code = page.getByLabel("6-digit code");
		await email.focus();
		await page.keyboard.type(EMAIL);
		await expect(sendButton(page)).toBeEnabled();
		await page.keyboard.press("Tab");
		await expect(sendButton(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(code).toBeFocused();
		await expect(main(page).getByRole("status")).toContainText(
			`We sent a code to ${EMAIL}`,
		);
		await expect(code).toHaveAccessibleDescription(
			new RegExp(`We sent a code to ${EMAIL}`),
		);
		await page.keyboard.type("000000");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("alert")).toContainText("That code is wrong");
		await expect(code).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(
			page.getByRole("button", { name: "Sign in", exact: true }),
		).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(
			page.getByRole("button", {
				name: "Use another address or send a new code",
			}),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(email).toBeFocused();
		await expect(main(page).getByRole("status")).toHaveText("");
		await expect(sendButton(page)).toBeEnabled();
		await page.keyboard.press("Enter");
		await expect(code).toBeFocused();
		await page.keyboard.type("123456");
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(atPage("/account"));
	});

	test("leaves focus where the reader moved it while the code was sending (ticket 137)", async ({
		page,
	}) => {
		await page.route("**/api/auth/code", async (route) => {
			await page.waitForTimeout(800);
			await route.fulfill({
				contentType: "application/json",
				body: JSON.stringify({ ok: true }),
			});
		});
		await openHydrated(page, "/account/sign-in");
		await sendCodeTo(page);
		const elsewhere = page.getByRole("link", { name: "Library" }).first();
		await elsewhere.focus();
		await expect(main(page).getByRole("status")).toContainText(
			`We sent a code to ${EMAIL}`,
		);
		await expect(elsewhere).toBeFocused();
	});

	test("retries a failed Account read on the delete page (ticket 140)", async ({
		page,
	}) => {
		await fakeApi(
			page,
			"/api/auth/sign-ins",
			[503, {}],
			[401, { error: "signed_out" }],
		);
		await openHydrated(page, "/account/delete");
		const failure = main(page).getByText(
			"Couldn't reach Speeedy to show your Account.",
		);
		await expect(failure).toBeVisible();
		await main(page).getByRole("button", { name: "Try again" }).click();
		await expect(main(page).getByLabel("Email address")).toBeVisible();
		await expect(failure).toHaveCount(0);
	});

	test("moves focus to the code field on the delete page too (ticket 137)", async ({
		page,
	}) => {
		await fakeApi(page, "/api/auth/sign-ins", [401, { error: "signed_out" }]);
		await fakeApi(page, "/api/auth/code", [200, { ok: true }]);
		await openHydrated(page, "/account/delete");
		await expect(page.getByLabel("I am 18 or older")).toHaveCount(0);
		await sendCodeTo(page, EMAIL);
		await expect(page.getByLabel("6-digit code")).toBeFocused();
		await expect(main(page).getByRole("status")).toContainText(
			`We sent a code to ${EMAIL}`,
		);
	});

	test("passes axe", async ({ page }) => {
		await openHydrated(page, "/account/sign-in");
		const results = await new AxeBuilder({ page }).analyze();
		expect(results.violations).toEqual([]);
	});
});

test.describe("checkout (ticket 99)", () => {
	const button = (page: Page) =>
		page.getByRole("button", { name: "Continue to checkout" });

	test("needs the 18+ tick, then goes to the checkout URL the Worker returns", async ({
		page,
	}) => {
		const bodies = await fakeApi(page, "/api/billing/checkout", [
			200,
			{ url: POLAR },
		]);
		await page.route("https://sandbox.polar.sh/**", (route) =>
			route.fulfill({ contentType: "text/html", body: "<title>Polar</title>" }),
		);
		await openHydrated(page, "/account/checkout");
		await expect(button(page)).toBeDisabled();
		await page.getByLabel("I am 18 or older").check();
		await button(page).click();
		await expect(page).toHaveURL(POLAR);
		expect(bodies).toEqual([{ adult: true }]);
	});

	test("sends a signed-out reader to sign in first", async ({ page }) => {
		await fakeTurnstile(page);
		await fakeApi(page, "/api/billing/checkout", [
			401,
			{ error: "signed_out" },
		]);
		await openHydrated(page, "/account/checkout");
		await page.getByLabel("I am 18 or older").check();
		await button(page).click();
		await expect(page).toHaveURL(
			/\/account\/sign-in\?next=\/account\/checkout$/,
		);
	});

	test("keeps keyboard focus on Continue when checkout fails (ticket 140)", async ({
		page,
	}) => {
		await fakeApi(page, "/api/billing/checkout", [503, {}]);
		await openHydrated(page, "/account/checkout");
		await page.getByLabel("I am 18 or older").check();
		await button(page).press("Enter");
		await expect(page.getByRole("alert")).toContainText(
			"Checkout didn't open.",
		);
		await expect(button(page)).toBeFocused();
	});

	test("says checkout opens soon while the Worker refuses it", async ({
		page,
	}) => {
		await fakeApi(page, "/api/billing/checkout", [
			403,
			{ error: "not_on_sale" },
		]);
		await openHydrated(page, "/account/checkout");
		await page.getByLabel("I am 18 or older").check();
		await button(page).click();
		await expect(page.getByRole("alert")).toContainText("Checkout opens soon.");
		await expect(page).toHaveURL(atPage("/account/checkout"));
	});

	test("points a reader who has Plus to the account page", async ({ page }) => {
		await fakeApi(page, "/api/billing/checkout", [
			409,
			{ error: "already_plus" },
		]);
		await openHydrated(page, "/account/checkout");
		await page.getByLabel("I am 18 or older").check();
		await button(page).click();
		const alert = page.getByRole("alert");
		await expect(alert).toContainText("This Account already has Plus.");
		await expect(
			alert.getByRole("link", { name: "Go to your Account" }),
		).toHaveAttribute("href", "/account");
	});

	test("passes axe", async ({ page }) => {
		await openHydrated(page, "/account/checkout");
		await expect(button(page)).toBeVisible();
		const results = await new AxeBuilder({ page }).analyze();
		expect(results.violations).toEqual([]);
	});
});

test.describe("coming back from checkout (ticket 99)", () => {
	test("waits for the webhook, then says Plus is active", async ({ page }) => {
		const free = planSnapshot(null);
		const plus = planSnapshot({
			entitlement: { plan: "plus", status: "active" },
		});
		const reads = await fakeApi(page, "/api/plan", [200, free], [200, plus]);
		await page.goto("/account/checkout/return");
		await expect(main(page).getByRole("status")).toHaveText(
			"Confirming Plus with Polar...",
		);
		await expect(main(page).getByRole("status")).toHaveText(
			"Plus is active on this Account.",
			{
				timeout: 10_000,
			},
		);
		expect(reads.length).toBe(2);
	});
});

test.describe("/plus, with Plus on sale", () => {
	test("links to checkout, and to sign-in for a reader who has Plus", async ({
		page,
	}) => {
		await openHydrated(page, "/plus");
		await expect(
			page.locator('main a[href="/account/checkout"]'),
		).toBeVisible();
		await expect(
			page.locator('main a[href^="/account/sign-in"]'),
		).toBeVisible();
		await expect(page.getByText("Checkout opens soon")).toHaveCount(0);
	});

	test("lists Quiz me's free daily and Plus monthly limits when its flag is on, and keeps Catch me up out (ticket 159)", async ({
		page,
	}) => {
		await aiFlagsOn(page);
		await openHydrated(page, "/plus");
		await expect(page.locator("#quiz")).toContainText("300");
		await expect(page.locator("#quiz")).toContainText("no daily limit");
		await expect(page.locator("#quiz")).toContainText("3 quizzes a day");
		await expect(page.locator("#quiz")).toContainText("pause until next month");
		await expect(page.locator("#free")).toContainText(
			"3 free AI quizzes a day",
		);
		await expect(page.locator("#free")).toContainText("pause until next month");
		await expect(page.locator("main")).not.toContainText(/Catch me up/i);
	});
});
