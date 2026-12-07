import { planSnapshot } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	nextAfterSignIn,
	openPortal,
	sendCode,
	startCheckout,
	verifyCode,
	waitForPlus,
} from "../src/lib/account/client.ts";
import {
	isDummySiteKey,
	TURNSTILE_SITE_KEY,
} from "../src/lib/account/turnstile.ts";
import { PLUS_ON_SALE } from "../src/lib/legal/status.ts";

interface Call {
	url: string;
	init: RequestInit;
	body: unknown;
}

/** A stand-in for the Worker: answers each call with the next status and body. */
function fakeWorker(...answers: [number, unknown][]) {
	const calls: Call[] = [];
	const fetcher = (async (url: string, init: RequestInit = {}) => {
		calls.push({
			url,
			init,
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		});
		const [status, body] = answers[calls.length - 1] ?? [500, {}];
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch;
	return { fetcher, calls };
}

describe("sending a sign-in code (ticket 99)", () => {
	it("posts the address and the Turnstile token as JSON to the same origin", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await sendCode("reader@example.com", "tok", fetcher)).toBe("sent");
		expect(calls[0]?.url).toBe("/api/auth/code");
		expect(calls[0]?.init.method).toBe("POST");
		expect(new Headers(calls[0]?.init.headers).get("content-type")).toBe(
			"application/json",
		);
		expect(calls[0]?.body).toEqual({
			email: "reader@example.com",
			turnstile: "tok",
		});
	});

	it("tells apart a limit, a mail failure, a refused check and anything else", async () => {
		const outcome = (status: number, body: unknown = {}) =>
			sendCode("r@example.com", "t", fakeWorker([status, body]).fetcher);
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(502, { error: "mail_failed" })).toBe("mail_failed");
		expect(await outcome(403, { error: "challenge_failed" })).toBe(
			"challenge_failed",
		);
		expect(await outcome(400, { error: "invalid_request" })).toBe("invalid");
		expect(await outcome(500)).toBe("failed");
		const offline = (async () => {
			throw new TypeError("offline");
		}) as typeof fetch;
		expect(await sendCode("r@example.com", "t", offline)).toBe("failed");
	});
});

describe("entering the code (ticket 99)", () => {
	it("sends the address, the code and the surface, and keeps the cookie the answer sets", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await verifyCode("r@example.com", "123456", "pwa", fetcher)).toBe(
			"signed_in",
		);
		expect(calls[0]?.url).toBe("/api/auth/verify");
		expect(calls[0]?.body).toEqual({
			email: "r@example.com",
			code: "123456",
			surface: "pwa",
		});
		expect(calls[0]?.init.credentials).toBe("same-origin");
	});

	it("says a wrong or used-up code apart from too many tries", async () => {
		const outcome = (status: number, body: unknown = {}) =>
			verifyCode(
				"r@example.com",
				"000000",
				"web",
				fakeWorker([status, body]).fetcher,
			);
		expect(await outcome(400, { error: "wrong_code" })).toBe("wrong_code");
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(400, { error: "invalid_request" })).toBe("invalid");
		expect(await outcome(500)).toBe("failed");
	});
});

describe("checkout (ticket 99)", () => {
	it("confirms 18+ and goes to the URL the Worker returns", async () => {
		const { fetcher, calls } = fakeWorker([
			200,
			{ url: "https://polar.sh/checkout/c1" },
		]);
		expect(await startCheckout(fetcher)).toEqual({
			kind: "redirect",
			url: "https://polar.sh/checkout/c1",
		});
		expect(calls[0]?.url).toBe("/api/billing/checkout");
		expect(calls[0]?.body).toEqual({ adult: true });
		expect(calls[0]?.init.credentials).toBe("same-origin");
	});

	it("sends a signed-out reader to sign in, and one who has Plus to the account page", async () => {
		const kind = async (status: number, body: unknown = {}) =>
			(await startCheckout(fakeWorker([status, body]).fetcher)).kind;
		expect(await kind(401, { error: "signed_out" })).toBe("signed_out");
		expect(await kind(409, { error: "already_plus" })).toBe("already_plus");
		expect(await kind(429)).toBe("rate_limited");
		expect(await kind(502)).toBe("failed");
		// A 200 without a URL is not followed anywhere.
		expect(await kind(200, { url: 5 })).toBe("failed");
	});

	it("follows only an https URL on Polar's own hosts", async () => {
		const kind = async (url: string) =>
			(await startCheckout(fakeWorker([200, { url }]).fetcher)).kind;
		expect(await kind("javascript:alert(1)")).toBe("failed");
		expect(await kind("https://evil.example/checkout")).toBe("failed");
		expect(await kind("https://polar.sh.evil.example/checkout")).toBe("failed");
		expect(await kind("http://polar.sh/checkout")).toBe("failed");
		expect(await kind("https://buy.polar.sh/polar_c_1")).toBe("redirect");
		expect(await kind("https://sandbox.polar.sh/checkout/c1")).toBe("redirect");
	});

	it("says checkout is not open yet before Plus goes on sale", async () => {
		const kind = async (status: number, body: unknown) =>
			(await startCheckout(fakeWorker([status, body]).fetcher)).kind;
		expect(await kind(403, { error: "not_on_sale" })).toBe("not_on_sale");
		// The same-site guard's 403 is not that.
		expect(await kind(403, { error: "cross_site" })).toBe("failed");
	});

	it("sends no Referrer-Policy of its own, so the browser keeps the Origin header", async () => {
		const { fetcher, calls } = fakeWorker([200, { url: "https://polar.sh/c" }]);
		await startCheckout(fetcher);
		expect(calls[0]?.init.referrerPolicy).toBeUndefined();
	});
});

describe("the billing portal (ticket 99)", () => {
	it("opens a fresh portal link, or says why not", async () => {
		const { fetcher, calls } = fakeWorker([
			200,
			{ url: "https://polar.sh/portal/p1" },
		]);
		expect(await openPortal(fetcher)).toEqual({
			kind: "redirect",
			url: "https://polar.sh/portal/p1",
		});
		expect(calls[0]?.url).toBe("/api/billing/portal");
		const kind = async (status: number) =>
			(await openPortal(fakeWorker([status, {}]).fetcher)).kind;
		expect(await kind(401)).toBe("signed_out");
		expect(await kind(404)).toBe("no_subscription");
		expect(await kind(502)).toBe("failed");
	});
});

describe("coming back from checkout (ticket 99)", () => {
	const plus = planSnapshot({
		entitlement: { plan: "plus", status: "active" },
	});
	const free = planSnapshot(null);
	const noWait = async () => {};

	it("waits for the webhook: free, free, then Plus", async () => {
		const answers = [free, free, plus];
		let reads = 0;
		const active = await waitForPlus(async () => answers[reads++] ?? free, {
			tries: 10,
			sleep: noWait,
		});
		expect(active).toBe(true);
		expect(reads).toBe(3);
	});

	it("gives up after its tries and says Plus is not confirmed yet", async () => {
		let reads = 0;
		const active = await waitForPlus(
			async () => {
				reads += 1;
				return free;
			},
			{ tries: 4, sleep: noWait },
		);
		expect(active).toBe(false);
		expect(reads).toBe(4);
	});
});

describe("where sign-in goes next (ticket 99)", () => {
	it("returns only to Speeedy's own account pages", () => {
		expect(nextAfterSignIn("/account/checkout")).toBe("/account/checkout");
		expect(nextAfterSignIn(null)).toBe("/account");
		for (const bad of [
			"https://evil.example/",
			"//evil.example",
			"/\\evil.example",
			"javascript:alert(1)",
			"/library",
			"/account/../library",
		])
			expect(nextAfterSignIn(bad), bad).toBe("/account");
	});
});

describe("the Turnstile site key (ticket 99 security gate)", () => {
	it("knows Cloudflare's dummy keys", () => {
		for (const key of [
			"1x00000000000000000000AA",
			"2x00000000000000000000AB",
			"1x00000000000000000000BB",
			"3x00000000000000000000FF",
		])
			expect(isDummySiteKey(key), key).toBe(true);
		expect(isDummySiteKey("0x4AAAAAAABkMYinukE8nzY")).toBe(false);
	});

	it("is a real key by the time Plus goes on sale", () => {
		// A dummy token's siteverify answer names example.com and no action, so the Worker's
		// hostname and action check refuses every code it sends.
		if (PLUS_ON_SALE) expect(isDummySiteKey(TURNSTILE_SITE_KEY)).toBe(false);
		else expect(isDummySiteKey(TURNSTILE_SITE_KEY)).toBe(true);
	});
});
