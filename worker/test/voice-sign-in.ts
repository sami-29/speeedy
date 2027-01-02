import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src";
import { requireSession } from "../src/auth";

export const SITE = "https://speeedy.app";
export const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
export const PERIOD_END = Date.UTC(2027, 0, 9, 12, 0, 0);

interface Mail {
	to: string;
	subject: string;
	text?: string;
}
export const mail: Mail[] = [];
let ipCounter = 0;

export const fakeEmail = {
	async send(message: Mail) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

export async function call(
	path: string,
	init: RequestInit & {
		cookie?: string;
		bindings?: Record<string, unknown>;
	} = {},
) {
	const { cookie, bindings, ...rest } = init;
	const headers = new Headers(rest.headers);
	if (rest.method && rest.method !== "GET" && !headers.has("origin")) {
		headers.set("origin", SITE);
		headers.set("sec-fetch-site", "same-origin");
	}
	if (cookie) headers.set("cookie", cookie);
	if (!headers.has("cf-connecting-ip")) {
		ipCounter += 1;
		headers.set("cf-connecting-ip", `198.51.100.${(ipCounter % 250) + 1}`);
	}
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(`${SITE}${path}`, { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{ ...env, EMAIL: fakeEmail, ...bindings } as unknown as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

export async function signIn(email: string, withPlus = true) {
	await call("/api/auth/code", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	const code = mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
	const res = await call("/api/auth/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, code, surface: "web", adult: true }),
	});
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("sign-in failed");
	if (withPlus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(session.account.id, PERIOD_END, NOW)
			.run();
	}
	return { cookie, accountId: session.account.id };
}
