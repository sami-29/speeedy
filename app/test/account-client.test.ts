import { planSnapshot } from "@speeedy/contracts";
import { describe, expect, it, vi } from "vitest";
import {
	ACCOUNT_EXPORT_PATH,
	confirmEmailChange,
	deleteAccount,
	nextAfterSignIn,
	openPortal,
	readAccount,
	sendCode,
	sendEmailChangeCode,
	signOut,
	signOutEverywhere,
	startCheckout,
	undoEmailChange,
	verifyCode,
	waitForPlus,
} from "../src/lib/account/client.ts";
import { onSignedInChange } from "../src/lib/account/signed-in.ts";
import {
	isDummySiteKey,
	TURNSTILE_SITE_KEY,
} from "../src/lib/account/turnstile.ts";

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
	it("sends the address, the code, the surface and optional adult flag, and keeps the cookie the answer sets", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(
			await verifyCode("r@example.com", "123456", "pwa", fetcher, true),
		).toBe("signed_in");
		expect(calls[0]?.url).toBe("/api/auth/verify");
		expect(calls[0]?.body).toEqual({
			email: "r@example.com",
			code: "123456",
			surface: "pwa",
			adult: true,
		});
		expect(calls[0]?.init.credentials).toBe("same-origin");

		const noAdult = fakeWorker([200, { ok: true }]);
		expect(
			await verifyCode("r@example.com", "123456", "web", noAdult.fetcher),
		).toBe("signed_in");
		expect(noAdult.calls[0]?.body).toEqual({
			email: "r@example.com",
			code: "123456",
			surface: "web",
		});
	});

	it("says a wrong code, missing 18+ tick and too many tries apart", async () => {
		const outcome = (status: number, body: unknown = {}) =>
			verifyCode(
				"r@example.com",
				"000000",
				"web",
				fakeWorker([status, body]).fetcher,
			);
		expect(await outcome(400, { error: "wrong_code" })).toBe("wrong_code");
		expect(await outcome(400, { error: "adult_required" })).toBe(
			"adult_required",
		);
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
		expect(nextAfterSignIn("/account/delete")).toBe("/account/delete");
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

	it("is a real key", () => {
		// A dummy token's siteverify answer names example.com and no action, so the Worker's
		// hostname and action check refuses every code it sends.
		expect(isDummySiteKey(TURNSTILE_SITE_KEY)).toBe(false);
	});
});

describe("reading the Account for the account page (ticket 47)", () => {
	const signIns = [
		{ id: "a", surface: "twa", lastUsedAt: 2, current: false },
		{ id: "b", surface: "web", lastUsedAt: 1, current: true },
	];

	it("gets the address and the Sign-ins from the same origin", async () => {
		const { fetcher, calls } = fakeWorker([
			200,
			{ email: "r@example.com", signIns },
		]);
		expect(await readAccount(fetcher)).toEqual({
			kind: "signed_in",
			email: "r@example.com",
			signIns,
		});
		expect(calls[0]?.url).toBe("/api/auth/sign-ins");
		expect(calls[0]?.init.credentials).toBe("same-origin");
	});

	it("tells signed out apart from a failure or an answer it cannot read", async () => {
		const outcome = async (status: number, body: unknown = {}) =>
			(await readAccount(fakeWorker([status, body]).fetcher)).kind;
		expect(await outcome(401, { error: "signed_out" })).toBe("signed_out");
		expect(await outcome(500)).toBe("failed");
		expect(await outcome(200, { email: 3, signIns: "x" })).toBe("failed");
	});
});

describe("signing out from the account page (ticket 47)", () => {
	it("ends one Sign-in by id, or this one with no id", async () => {
		const { fetcher, calls } = fakeWorker(
			[200, { ok: true }],
			[200, { ok: true }],
		);
		expect(await signOut("a", fetcher)).toBe("done");
		expect(await signOut(undefined, fetcher)).toBe("done");
		expect(calls.map((c) => [c.url, c.body])).toEqual([
			["/api/auth/sign-out", { id: "a" }],
			["/api/auth/sign-out", {}],
		]);
	});

	it("signs out everywhere, and reports a failure", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }], [500, {}]);
		expect(await signOutEverywhere(fetcher)).toBe("done");
		expect(await signOutEverywhere(fetcher)).toBe("failed");
		expect(calls[0]?.url).toBe("/api/auth/sign-out-everywhere");
	});
});

describe("changing the email address (ticket 47)", () => {
	it("asks for a code at the new address", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await sendEmailChangeCode("new@example.com", fetcher)).toBe("sent");
		expect(calls[0]?.url).toBe("/api/auth/email-code");
		expect(calls[0]?.body).toEqual({ email: "new@example.com" });
	});

	it("says why a code did not go out", async () => {
		const outcome = (status: number, body: unknown = {}) =>
			sendEmailChangeCode("n@example.com", fakeWorker([status, body]).fetcher);
		expect(await outcome(400, { error: "same_email" })).toBe("same");
		expect(await outcome(400, { error: "invalid_request" })).toBe("invalid");
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(502)).toBe("mail_failed");
		expect(await outcome(401)).toBe("signed_out");
		expect(await outcome(500)).toBe("failed");
	});

	it("confirms with the code, and tells a wrong code from a taken address", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await confirmEmailChange("n@example.com", "123456", fetcher)).toBe(
			"changed",
		);
		expect(calls[0]?.url).toBe("/api/auth/email-verify");
		expect(calls[0]?.body).toEqual({ email: "n@example.com", code: "123456" });
		const outcome = (status: number, body: unknown = {}) =>
			confirmEmailChange(
				"n@example.com",
				"1",
				fakeWorker([status, body]).fetcher,
			);
		expect(await outcome(400, { error: "wrong_code" })).toBe("wrong_code");
		expect(await outcome(400, { error: "invalid_request" })).toBe("invalid");
		expect(await outcome(409, { error: "email_taken" })).toBe("taken");
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(401)).toBe("signed_out");
		expect(await outcome(500)).toBe("failed");
	});
});

describe("undoing an email change from the old address (issue 104)", () => {
	it("sends the link's token, and says why an undo did not happen", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await undoEmailChange("t0ken", fetcher)).toBe("undone");
		expect(calls[0]?.url).toBe("/api/auth/email-revert");
		expect(calls[0]?.body).toEqual({ token: "t0ken" });
		const outcome = (status: number, body: unknown = {}) =>
			undoEmailChange("t0ken", fakeWorker([status, body]).fetcher);
		expect(await outcome(400, { error: "invalid_link" })).toBe("invalid_link");
		expect(await outcome(409, { error: "email_taken" })).toBe("taken");
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(500)).toBe("failed");
	});
});

describe("deleting the Account and downloading data (ticket 50)", () => {
	it("points export at the same-origin streaming route", () => {
		expect(ACCOUNT_EXPORT_PATH).toBe("/api/account/export");
	});

	it("posts confirmation to /api/account/delete and classifies outcomes", async () => {
		const { fetcher, calls } = fakeWorker([200, { ok: true }]);
		expect(await deleteAccount(fetcher)).toBe("deleted");
		expect(calls[0]?.url).toBe("/api/account/delete");
		expect(calls[0]?.body).toEqual({ confirm: true });
		expect(calls[0]?.init.credentials).toBe("same-origin");

		const outcome = (status: number) =>
			deleteAccount(fakeWorker([status, {}]).fetcher);
		expect(await outcome(401)).toBe("signed_out");
		expect(await outcome(429)).toBe("rate_limited");
		expect(await outcome(502)).toBe("failed");
	});
});

describe("telling the page who is signed in (ticket 120)", () => {
	const ok: [number, unknown] = [200, { ok: true }];

	async function changes(call: (fetcher: typeof fetch) => Promise<unknown>) {
		const heard = vi.fn();
		const stop = onSignedInChange(heard);
		try {
			await call(fakeWorker(ok).fetcher);
			await call(fakeWorker([500, {}]).fetcher);
			return heard.mock.calls.length;
		} finally {
			stop();
		}
	}

	it("says so once for each call that changes this browser's session", async () => {
		expect(
			await changes((fetcher) =>
				verifyCode("r@example.com", "123456", "web", fetcher),
			),
		).toBe(1);
		expect(await changes((fetcher) => signOut(undefined, fetcher))).toBe(1);
		expect(await changes(signOutEverywhere)).toBe(1);
		expect(await changes(deleteAccount)).toBe(1);
		expect(await changes((fetcher) => undoEmailChange("t0ken", fetcher))).toBe(
			1,
		);
	});

	it("says nothing when another device's Sign-in ends", async () => {
		expect(await changes((fetcher) => signOut("other", fetcher))).toBe(0);
	});
});
