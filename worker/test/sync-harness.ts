import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TURNSTILE_ACTION } from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { SYNC_PROTOCOL_CURRENT } from "../src/sync";
import { network } from "./network";

// Signed-in readers for the Sync tests: the real Worker, local D1 and R2, a fake mailbox for
// sign-in codes, and a fixed clock. `useSyncHarness()` resets all of it before each test.

export const SITE = "https://speeedy.app";
export const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const PERIOD_END = Date.UTC(2027, 0, 10, 12, 0, 0);

let mail: { subject?: string; text?: string }[] = [];
let ipCounter = 0;
/** The Account each signed-in cookie is for, so a Sync call names it as the app does. */
const accountOf = new Map<string, string>();

const fakeEmail = {
	async send(message: { subject?: string; text?: string }) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

export type CallInit = RequestInit & {
	cookie?: string;
	/** The `x-sync-protocol` header; null sends none. */
	protocol?: number | null;
	/**
	 * The `x-sync-account` header a Sync call sends: the cookie's own Account unless named;
	 * null sends none.
	 */
	account?: string | null;
	/** Bindings to replace for this request. */
	bindings?: Record<string, unknown>;
};

/** One request to the Worker, as the browser on speeedy.app would send it. */
export async function call(path: string, init: CallInit = {}) {
	const {
		cookie,
		protocol = SYNC_PROTOCOL_CURRENT,
		account,
		bindings,
		...rest
	} = init;
	const headers = new Headers(rest.headers);
	const named =
		account === undefined && cookie ? accountOf.get(cookie) : account;
	if (named && path.startsWith("/api/sync/") && !headers.has("x-sync-account"))
		headers.set("x-sync-account", named);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (protocol !== null && !headers.has("x-sync-protocol")) {
		headers.set("x-sync-protocol", String(protocol));
	}
	if (cookie) headers.set("cookie", cookie);
	if (!headers.has("cf-connecting-ip")) {
		ipCounter += 1;
		headers.set("cf-connecting-ip", `198.51.100.${(ipCounter % 250) + 1}`);
	}
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(new URL(path, SITE), { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{ ...env, EMAIL: fakeEmail, ...bindings } as unknown as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

/** A rate limiter that never says no, for tests about something else. */
export const UNLIMITED = {
	SYNC_LIMITER: { limit: async () => ({ success: true }) },
	SYNC_TEXT_LIMITER: { limit: async () => ({ success: true }) },
	SYNC_PULL_LIMITER: { limit: async () => ({ success: true }) },
};

/**
 * The browser's `fetch` for one signed-in reader: same-origin calls to the Worker with their
 * session cookie, so the app's own Sync code can run against it unchanged.
 */
export function browserFetch(
	cookie: string,
	bindings?: Record<string, unknown>,
): typeof fetch {
	return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const path =
			typeof input === "string" || input instanceof URL
				? String(input)
				: input.url;
		const headers = new Headers(init.headers);
		const response = await call(path, {
			...init,
			headers,
			cookie,
			protocol: null,
			// The app names the Account itself.
			account: null,
			bindings,
		});
		return response;
	}) as typeof fetch;
}

export async function signIn(
	email: string,
	options: { plus?: boolean; consent?: "on" | "off" | null } = {},
) {
	const { plus = true, consent = "on" } = options;
	await call("/api/auth/code", {
		method: "POST",
		protocol: null,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
	const res = await call("/api/auth/verify", {
		method: "POST",
		protocol: null,
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, code, surface: "web", adult: true }),
	});
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	const accountId = session.account.id;
	accountOf.set(cookie, accountId);
	if (plus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(accountId, PERIOD_END, NOW)
			.run();
	}
	if (consent !== null) {
		await env.DB.prepare(
			"INSERT INTO sync_consent (account_id, consent, changed_at) VALUES (?1, ?2, ?3)",
		)
			.bind(accountId, consent, NOW)
			.run();
	}
	return { cookie, accountId };
}

/** Resets accounts, mail and the clock before each test of the file that calls it. */
export function useSyncHarness() {
	beforeEach(async () => {
		mail = [];
		accountOf.clear();
		vi.spyOn(clock, "now").mockReturnValue(NOW);
		await env.DB.batch([
			env.DB.prepare("DELETE FROM auth_accounts"),
			env.DB.prepare("DELETE FROM pending_r2_erasures"),
		]);
		network.use(
			http.post("https://posthog.test/batch/", () =>
				HttpResponse.json({ status: 1 }),
			),
			http.post(
				"https://challenges.cloudflare.com/turnstile/v0/siteverify",
				() =>
					HttpResponse.json({
						success: true,
						hostname: "speeedy.app",
						action: TURNSTILE_ACTION,
					}),
			),
		);
	});
	afterEach(() => vi.restoreAllMocks());
}
