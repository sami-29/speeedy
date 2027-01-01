// Ticket 160 tests-first suite: age confirmation (18+), server-recorded per-Account
// per-feature AI permission, Doubleword-only Quiz me routing, and machine-readable
// provenance on quiz responses.
import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	AI_HOSTS,
	AI_NOTICE_VERSION,
	AI_PERMISSION_PATH,
	AI_PROVENANCE_SCHEMA,
	NO_STORAGE_PROVIDER,
	TURNSTILE_ACTION,
} from "@speeedy/contracts";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src";
import { clock, requireSession } from "../src/auth";
import { network } from "./network";
import { acceptAll, POSTHOG_CAPTURE_URL } from "./posthog-capture";

const SITE = "https://speeedy.app";
const CHAT = "https://eu.openrouter.ai/api/v1/chat/completions";
const KEY = "sk-or-v1-test-key-160";
const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const PERIOD_END = Date.UTC(2027, 1, 1, 12, 0, 0);

const PASSAGE = [
	"The lighthouse keeper climbed the stairs every evening at dusk.",
	"His daughter counted the ships that passed the northern rocks.",
	"In winter the harbour froze and the fishing boats stayed home.",
	"A storm in March broke the great lamp into seven pieces.",
	"The village paid a glassmaker from the city to mend it.",
	"By April the light swept the bay again each night.",
	"The keeper wrote every ship's name in a green book.",
	"Nobody in the village ever read the green book.",
].join(" ");

type Mail = { to: string; subject: string; text?: string };
type Chat = { body: Record<string, unknown> };

let mail: Mail[];
let chats: Chat[];
let ipCounter = 0;

const fakeEmail = {
	async send(message: Mail) {
		mail.push(message);
		return { messageId: `m${mail.length}` };
	},
};

function goodQuiz() {
	const sentences = PASSAGE.split(/(?<=[.!?])\s+/);
	return JSON.stringify({
		questions: sentences.slice(0, 7).map((evidence, n) => ({
			question: `What does sentence ${n + 1} say?`,
			options: [
				`Alpha ${n + 1}`,
				`Beta ${n + 1}`,
				`Gamma ${n + 1}`,
				`Delta ${n + 1}`,
			],
			answer: 0,
			evidence,
		})),
	});
}

async function call(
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
		headers.set("cf-connecting-ip", `198.51.101.${(ipCounter % 250) + 1}`);
	}
	const ctx = createExecutionContext();
	const res = await worker.fetch(
		new Request(`${SITE}${path}`, { ...rest, headers }) as Parameters<
			typeof worker.fetch
		>[0],
		{
			...env,
			EMAIL: fakeEmail,
			OPENROUTER_API_KEY: KEY,
			...bindings,
		} as unknown as Env,
		ctx,
	);
	await waitOnExecutionContext(ctx);
	return res;
}

async function requestCode(email: string) {
	const res = await call("/api/auth/code", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ email, turnstile: "ok" }),
	});
	expect(res.status).toBe(200);
	return mail.at(-1)?.subject?.match(/\d{6}/)?.[0] ?? "";
}

async function verifySignIn(email: string, code: string, adult?: boolean) {
	const payload: Record<string, unknown> = { email, code, surface: "web" };
	if (adult !== undefined) payload.adult = adult;
	return call("/api/auth/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

async function makeAccount(
	email: string,
	{ plus = false, adult = true }: { plus?: boolean; adult?: boolean } = {},
) {
	const code = await requestCode(email);
	const res = await verifySignIn(email, code, adult ? true : undefined);
	expect(res.status).toBe(200);
	const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
	const session = await requireSession(
		new Request(`${SITE}/api/plan`, { headers: { cookie } }),
	);
	if (!session) throw new Error("session missing");
	if (plus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(session.account.id, PERIOD_END, NOW)
			.run();
	}
	return { cookie, accountId: session.account.id };
}

async function seedLegacyAccount(
	email: string,
	{ plus = true }: { plus?: boolean } = {},
) {
	const id = crypto.randomUUID();
	await env.DB.prepare(
		"INSERT INTO auth_accounts (id, email, created_at, adult_at, last_sign_in_at) VALUES (?1, ?2, ?3, NULL, ?3)",
	)
		.bind(id, email, NOW - 86_400_000)
		.run();
	if (plus) {
		await env.DB.prepare(
			`INSERT INTO billing_entitlements (account_id, plan, status, provider, period_end, first_active_at, as_of)
			 VALUES (?1, 'plus', 'active', 'polar', ?2, ?3, ?3)`,
		)
			.bind(id, PERIOD_END, NOW - 86_400_000)
			.run();
	}
	return id;
}

beforeEach(async () => {
	mail = [];
	chats = [];
	vi.spyOn(clock, "now").mockReturnValue(NOW);
	await env.FLAGS_KV.put("ai", "on");
	await env.FLAGS_KV.put("ai_quiz", "on");
	await env.FLAGS_KV.put("ai_reminder", "off");
	network.use(
		http.post(POSTHOG_CAPTURE_URL, acceptAll),
		http.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", () =>
			HttpResponse.json({
				success: true,
				hostname: "speeedy.app",
				action: TURNSTILE_ACTION,
			}),
		),
		http.post(CHAT, async ({ request }) => {
			chats.push({ body: (await request.json()) as Record<string, unknown> });
			return HttpResponse.json({
				id: "gen-160",
				choices: [{ message: { role: "assistant", content: goodQuiz() } }],
				usage: { prompt_tokens: 900, completion_tokens: 700, cost: 0.0004 },
			});
		}),
	);
});

afterEach(() => vi.restoreAllMocks());

describe("ticket 160: Doubleword only for Quiz me", () => {
	it("removes Inceptron from AI_HOSTS and routes Quiz me to Doubleword only", async () => {
		expect(AI_HOSTS).toEqual(["doubleword"]);
		const { cookie, accountId } = await makeAccount("host-only@example.com");
		const grant = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId,
				revision: 0,
			}),
		});
		expect(grant.status).toBe(200);
		const res = await call("/api/ai/quiz", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(res.status).toBe(200);
		expect(chats).toHaveLength(1);
		expect(chats[0]?.body.provider).toEqual({
			...NO_STORAGE_PROVIDER,
			only: ["doubleword"],
		});
	});
});

describe("ticket 160: 18+ age check on Account creation and AI", () => {
	it("requires adult: true to create a new Account without using up the code, stores the first yes, and rejects reuse after success", async () => {
		const email = "new-age@example.com";
		const code1 = await requestCode(email);
		const refused = await verifySignIn(email, code1);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toEqual({ error: "adult_required" });
		expect(
			await env.DB.prepare("SELECT id FROM auth_accounts WHERE email = ?1")
				.bind(email)
				.first(),
		).toBeNull();

		// The same code still works once 18+ is ticked.
		const created = await verifySignIn(email, code1, true);
		expect(created.status).toBe(200);
		const row1 = await env.DB.prepare(
			"SELECT id, adult_at FROM auth_accounts WHERE email = ?1",
		)
			.bind(email)
			.first<{ id: string; adult_at: number | null }>();
		expect(row1?.adult_at).toBe(NOW);

		// A right code cannot be reused after success.
		const reuseAdult = await verifySignIn(email, code1, true);
		expect(reuseAdult.status).toBe(400);
		expect(await reuseAdult.json()).toEqual({ error: "wrong_code" });
		const reusePlain = await verifySignIn(email, code1);
		expect(reusePlain.status).toBe(400);
		expect(await reusePlain.json()).toEqual({ error: "wrong_code" });

		// A later sign-in keeps the date of the FIRST yes, works without the tick, and consumes the code.
		vi.spyOn(clock, "now").mockReturnValue(NOW + 10 * 86_400_000);
		const code2 = await requestCode(email);
		const again = await verifySignIn(email, code2);
		expect(again.status).toBe(200);
		const reuseExisting = await verifySignIn(email, code2);
		expect(reuseExisting.status).toBe(400);
		expect(await reuseExisting.json()).toEqual({ error: "wrong_code" });
		const row2 = await env.DB.prepare(
			"SELECT adult_at FROM auth_accounts WHERE email = ?1",
		)
			.bind(email)
			.first<{ adult_at: number | null }>();
		expect(row2?.adult_at).toBe(NOW);
	});

	it("keeps the 5-try limit and 10-minute expiry strict across adult_required", async () => {
		// 5 wrong guesses kill the code even if the 6th guess is right.
		const killedEmail = "killed-tries@example.com";
		const killedCode = await requestCode(killedEmail);
		const wrong = killedCode === "000000" ? "111111" : "000000";
		for (let i = 0; i < 5; i++) {
			const res = await verifySignIn(killedEmail, wrong);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ error: "wrong_code" });
		}
		const afterLimit = await verifySignIn(killedEmail, killedCode);
		expect(afterLimit.status).toBe(400);
		expect(await afterLimit.json()).toEqual({ error: "wrong_code" });

		// 4 wrong guesses followed by the right code still lets 18+ confirmation finish.
		const fifthEmail = "fifth-try@example.com";
		const fifthCode = await requestCode(fifthEmail);
		const wrongFifth = fifthCode === "000000" ? "111111" : "000000";
		for (let i = 0; i < 4; i++) {
			expect((await verifySignIn(fifthEmail, wrongFifth)).status).toBe(400);
		}
		const needsAdult = await verifySignIn(fifthEmail, fifthCode);
		expect(needsAdult.status).toBe(400);
		expect(await needsAdult.json()).toEqual({ error: "adult_required" });
		const finished = await verifySignIn(fifthEmail, fifthCode, true);
		expect(finished.status).toBe(200);

		// Getting adult_required does not extend the 10-minute expiry.
		const expiryEmail = "expiry-adult@example.com";
		const expiryCode = await requestCode(expiryEmail);
		const first = await verifySignIn(expiryEmail, expiryCode);
		expect(first.status).toBe(400);
		expect(await first.json()).toEqual({ error: "adult_required" });
		vi.spyOn(clock, "now").mockReturnValue(NOW + 10 * 60 * 1000 + 1);
		const expired = await verifySignIn(expiryEmail, expiryCode, true);
		expect(expired.status).toBe(400);
		expect(await expired.json()).toEqual({ error: "wrong_code" });
	});

	it("does not reveal whether an email already has an Account during send-code or wrong-code verify", async () => {
		await seedLegacyAccount("exists-probe@example.com", { plus: true });
		for (const email of [
			"exists-probe@example.com",
			"nobody-probe@example.com",
		]) {
			const codeRes = await call("/api/auth/code", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ email, turnstile: "ok" }),
			});
			expect(codeRes.status).toBe(200);
			expect(await codeRes.json()).toEqual({ ok: true });

			const wrongRes = await verifySignIn(email, "000000", false);
			expect(wrongRes.status).toBe(400);
			expect(await wrongRes.json()).toEqual({ error: "wrong_code" });
		}
	});

	it("lets an existing Plus Account without adult_at sign in and use Plus, refuses AI with adult_required, then unlocks after one confirmation", async () => {
		const email = "legacy-plus@example.com";
		const accountId = await seedLegacyAccount(email, { plus: true });

		// Can still sign in without adult: true.
		const code = await requestCode(email);
		const signed = await verifySignIn(email, code);
		expect(signed.status).toBe(200);
		const cookie = signed.headers.get("set-cookie")?.split(";")[0] ?? "";

		// Everything else works, Plus included.
		const plan = await call("/api/plan", { cookie });
		expect(plan.status).toBe(200);
		expect(await plan.json()).toMatchObject({ plan: "plus" });
		const signIns = await call("/api/auth/sign-ins", { cookie });
		expect(signIns.status).toBe(200);

		// Usage reports adult: false and permission: false.
		const beforeUsage = await call("/api/ai/usage?kind=quiz", { cookie });
		expect(beforeUsage.status).toBe(200);
		expect(await beforeUsage.json()).toMatchObject({
			adult: false,
			permission: false,
			state: "on",
		});

		// Even if a permission row existed, AI is refused with adult_required.
		await env.DB.prepare(
			`INSERT INTO ai_permissions (account_id, kind, state, notice_version, changed_at)
			 VALUES (?1, 'quiz', 'granted', ?2, ?3)`,
		)
			.bind(accountId, AI_NOTICE_VERSION.quiz, NOW)
			.run();
		const refusedAi = await call("/api/ai/quiz", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(refusedAi.status).toBe(403);
		expect(await refusedAi.json()).toEqual({ error: "adult_required" });
		expect(chats).toHaveLength(0);

		// Granting permission without adult: true on an unconfirmed Account is refused.
		const grantNoAdult = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId,
				revision: 1,
			}),
		});
		expect(grantNoAdult.status).toBe(403);
		expect(await grantNoAdult.json()).toEqual({ error: "adult_required" });

		// Confirming 18+ once unlocks AI and stores adult_at.
		const grantWithAdult = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId,
				revision: 1,
				adult: true,
			}),
		});
		expect(grantWithAdult.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT adult_at FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.first("adult_at"),
		).toBe(NOW);

		const okAi = await call("/api/ai/quiz", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(okAi.status).toBe(200);
		expect(chats).toHaveLength(1);
	});

	it("includes adultAt and aiPermissions in Account export and deletes both with the Account", async () => {
		const { cookie, accountId } = await makeAccount("export-160@example.com");
		await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId,
				revision: 0,
			}),
		});
		const exp = await call("/api/account/export", { cookie });
		expect(exp.status).toBe(200);
		const data = (await exp.json()) as {
			account: {
				adultAt: number | null;
				aiPermissions: {
					kind: string;
					state: string;
					noticeVersion: string;
					changedAt: number;
				}[];
			};
		};
		expect(data.account.adultAt).toBe(NOW);
		expect(data.account.aiPermissions).toEqual([
			{
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				changedAt: NOW,
			},
		]);

		const del = await call("/api/account/delete", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ confirm: true }),
		});
		expect(del.status).toBe(200);
		expect(
			await env.DB.prepare("SELECT * FROM auth_accounts WHERE id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT * FROM ai_permissions WHERE account_id = ?1")
				.bind(accountId)
				.first(),
		).toBeNull();
	});
});

describe("ticket 160: per-Account, per-feature server AI permission", () => {
	function permission(
		cookie: string,
		state: "granted" | "withdrawn",
		DB = env.DB,
		revision = 0,
		accountId?: string,
	) {
		return call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(
				state === "granted"
					? {
							kind: "quiz",
							state,
							noticeVersion: AI_NOTICE_VERSION.quiz,
							accountId,
							revision,
						}
					: { kind: "quiz", state },
			),
			bindings: { DB },
		});
	}

	// Let a second tab finish its withdrawal while the first is waiting on D1.
	function duringBatch(cookie: string, when: "before" | "after", nth = 1) {
		let withdrawn: number | undefined;
		async function withdraw() {
			vi.mocked(clock.now).mockReturnValue(NOW + 1000);
			withdrawn = (await permission(cookie, "withdrawn")).status;
		}
		const DB = new Proxy(env.DB, {
			get(target, name) {
				if (name === "batch") {
					return async (statements: D1PreparedStatement[]) => {
						const pause = --nth === 0;
						if (pause && when === "before") await withdraw();
						const result = await target.batch(statements);
						if (pause && when === "after") await withdraw();
						return result;
					};
				}
				const value = Reflect.get(target, name);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		return { DB, status: () => withdrawn };
	}

	it("keeps a withdrawal when an earlier duplicate grant finishes late", async () => {
		const { cookie, accountId } = await makeAccount("duplicate@example.test");
		const first = await permission(cookie, "granted", env.DB, 0, accountId);
		expect(first.status).toBe(200);
		expect(await first.json()).toMatchObject({ revision: 1 });
		const withdrawal = duringBatch(cookie, "before");
		const late = await permission(
			cookie,
			"granted",
			withdrawal.DB,
			1,
			accountId,
		);
		expect(withdrawal.status()).toBe(200);
		expect(late.status).toBe(409);
		expect(await late.json()).toEqual({ error: "ai_permission_stale" });
		const usage = await call("/api/ai/usage?kind=quiz", { cookie });
		expect(await usage.json()).toMatchObject({
			accountId,
			permission: false,
			permissionRevision: 2,
		});
		// Re-granting with the fresh revision succeeds.
		const regrant = await permission(cookie, "granted", env.DB, 2, accountId);
		expect(regrant.status).toBe(200);
		expect(await regrant.json()).toMatchObject({ revision: 3 });
	});

	it("rejects a stale first grant when no row existed yet and a withdrawal or another tab got there first", async () => {
		const { cookie, accountId } = await makeAccount("first-race@example.test");
		const before = await call("/api/ai/usage?kind=quiz", { cookie });
		expect(await before.json()).toMatchObject({
			accountId,
			permission: false,
			permissionRevision: 0,
		});
		// Another tab hides AI (withdrawing all kinds) before any row exists.
		const hide = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "all", state: "withdrawn" }),
		});
		expect(hide.status).toBe(200);
		// Tab A's in-flight first grant (revision 0) is rejected atomically.
		const lateFirst = await permission(cookie, "granted", env.DB, 0, accountId);
		expect(lateFirst.status).toBe(409);
		expect(await lateFirst.json()).toEqual({ error: "ai_permission_stale" });
		const after = await call("/api/ai/usage?kind=quiz", { cookie });
		expect(await after.json()).toMatchObject({
			accountId,
			permission: false,
			permissionRevision: 1,
		});

		// Stale first grant with adult: true on a legacy Account leaves adult_at unset too.
		const legacyEmail = "legacy-stale@example.test";
		const legacyId = await seedLegacyAccount(legacyEmail, { plus: true });
		const code = await requestCode(legacyEmail);
		const signed = await verifySignIn(legacyEmail, code);
		const legacyCookie = signed.headers.get("set-cookie")?.split(";")[0] ?? "";
		expect((await permission(legacyCookie, "withdrawn")).status).toBe(200);
		const staleAdult = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie: legacyCookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: legacyId,
				revision: 0,
				adult: true,
			}),
		});
		expect(staleAdult.status).toBe(409);
		expect(
			await env.DB.prepare("SELECT adult_at FROM auth_accounts WHERE id = ?1")
				.bind(legacyId)
				.first("adult_at"),
		).toBeNull();

		// Missing or invalid revision or accountId on grant is a 400 bad_request.
		const missingRev = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId,
			}),
		});
		expect(missingRev.status).toBe(400);
		const missingAccount = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				revision: 1,
			}),
		});
		expect(missingAccount.status).toBe(400);
	});

	it("binds grants to the Account shown on the notice, refusing a switch to Account B at revision 0 or 2 before writing anything", async () => {
		const accountA = await makeAccount("switch-a@example.test");
		const accountB = await makeAccount("switch-b@example.test");
		// Advance both A and B to revision 2 (granted -> withdrawn).
		expect(
			(
				await permission(
					accountA.cookie,
					"granted",
					env.DB,
					0,
					accountA.accountId,
				)
			).status,
		).toBe(200);
		expect((await permission(accountA.cookie, "withdrawn")).status).toBe(200);
		expect(
			(
				await permission(
					accountB.cookie,
					"granted",
					env.DB,
					0,
					accountB.accountId,
				)
			).status,
		).toBe(200);
		expect((await permission(accountB.cookie, "withdrawn")).status).toBe(200);

		// A notice opened under A at revision 2 cannot grant permission to B even though B is also at revision 2.
		const mismatchRev2 = await permission(
			accountB.cookie,
			"granted",
			env.DB,
			2,
			accountA.accountId,
		);
		expect(mismatchRev2.status).toBe(409);
		expect(await mismatchRev2.json()).toEqual({ error: "ai_permission_stale" });
		const bUsage = await call("/api/ai/usage?kind=quiz", {
			cookie: accountB.cookie,
		});
		expect(await bUsage.json()).toMatchObject({
			accountId: accountB.accountId,
			permission: false,
			permissionRevision: 2,
		});

		// Same for a first grant at revision 0 on an unconfirmed legacy Account B: adult_at stays NULL too.
		const legacyEmail = "switch-legacy-b@example.test";
		const legacyId = await seedLegacyAccount(legacyEmail, { plus: true });
		const code = await requestCode(legacyEmail);
		const signed = await verifySignIn(legacyEmail, code);
		const legacyCookie = signed.headers.get("set-cookie")?.split(";")[0] ?? "";
		const mismatchRev0 = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie: legacyCookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: accountA.accountId,
				revision: 0,
				adult: true,
			}),
		});
		expect(mismatchRev0.status).toBe(409);
		expect(await mismatchRev0.json()).toEqual({ error: "ai_permission_stale" });
		expect(
			await env.DB.prepare("SELECT adult_at FROM auth_accounts WHERE id = ?1")
				.bind(legacyId)
				.first("adult_at"),
		).toBeNull();
		expect(
			await env.DB.prepare("SELECT * FROM ai_permissions WHERE account_id = ?1")
				.bind(legacyId)
				.first(),
		).toBeNull();

		// A quiz request sent under B's session when only A granted permission is refused with 0 sends.
		expect(
			(
				await permission(
					accountA.cookie,
					"granted",
					env.DB,
					2,
					accountA.accountId,
				)
			).status,
		).toBe(200);
		const bQuiz = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountB.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(bQuiz.status).toBe(403);
		expect(await bQuiz.json()).toEqual({ error: "ai_consent_required" });
		expect(chats).toHaveLength(0);
	});

	it.each([1, 2])(
		"does not send attempt %i if Settings confirms withdrawal while the budget write is returning",
		async (stopAt) => {
			const { cookie, accountId } = await makeAccount(
				`budget-${stopAt}@example.test`,
			);
			expect(
				(await permission(cookie, "granted", env.DB, 0, accountId)).status,
			).toBe(200);
			// Seed non-zero counters so a double release would drop below the baseline.
			await env.DB.prepare(
				`INSERT INTO ai_global_budget (month, used_microdollars, free_used_microdollars)
				 VALUES ('2027-01', 10000, 10000)
				 ON CONFLICT (month) DO UPDATE SET
				   used_microdollars = used_microdollars + 10000,
				   free_used_microdollars = free_used_microdollars + 10000`,
			).run();
			if (stopAt === 2) {
				network.use(
					http.post(CHAT, async ({ request }) => {
						chats.push({ body: (await request.json()) as Chat["body"] });
						return HttpResponse.json({
							choices: [],
							usage: { cost: 0.0001 },
						});
					}),
				);
			}
			const beforeBudget = (await env.DB.prepare(
				"SELECT used_microdollars, free_used_microdollars FROM ai_global_budget WHERE month = '2027-01'",
			).first<{
				used_microdollars: number;
				free_used_microdollars: number;
			}>()) ?? {
				used_microdollars: 0,
				free_used_microdollars: 0,
			};
			// The budget has been reserved, but the caller has not yet resumed.
			const withdrawal = duringBatch(cookie, "after", stopAt);
			const result = await call("/api/ai/quiz", {
				method: "POST",
				cookie,
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ passage: PASSAGE, language: "en" }),
				bindings: { DB: withdrawal.DB },
			});
			expect(withdrawal.status()).toBe(200);
			expect(chats.length).toBe(stopAt - 1);
			expect(result.status).toBe(403);
			expect(await result.json()).toEqual({ error: "ai_consent_required" });

			// Unused budget estimate was released exactly once and the use was given back once.
			const budget = await env.DB.prepare(
				"SELECT used_microdollars, free_used_microdollars FROM ai_global_budget WHERE month = '2027-01'",
			).first<{ used_microdollars: number; free_used_microdollars: number }>();
			const expectedCost = stopAt === 1 ? 0 : 100;
			expect(budget).toEqual({
				used_microdollars: beforeBudget.used_microdollars + expectedCost,
				free_used_microdollars:
					beforeBudget.free_used_microdollars + expectedCost,
			});
			const afterUsage = await call("/api/ai/usage?kind=quiz", { cookie });
			expect(await afterUsage.json()).toMatchObject({ used: 0 });
			const actions = await env.DB.prepare(
				"SELECT state FROM ai_actions WHERE account_id = ?1",
			)
				.bind(accountId)
				.all<{ state: string }>();
			expect(actions.results).toEqual(
				stopAt === 1 ? [] : [{ state: "refunded" }],
			);
		},
	);

	it("retries releasing the unused budget estimate once in finally when the first release write fails, leaving both counters exact", async () => {
		const { cookie, accountId } = await makeAccount(
			"release-retry@example.test",
		);
		expect(
			(await permission(cookie, "granted", env.DB, 0, accountId)).status,
		).toBe(200);
		// Seed non-zero counters so a double release would underflow below baseline.
		await env.DB.prepare(
			`INSERT INTO ai_global_budget (month, used_microdollars, free_used_microdollars)
			 VALUES ('2027-01', 10000, 10000)
			 ON CONFLICT (month) DO UPDATE SET
			   used_microdollars = used_microdollars + 10000,
			   free_used_microdollars = free_used_microdollars + 10000`,
		).run();
		const beforeBudget = await env.DB.prepare(
			"SELECT used_microdollars, free_used_microdollars FROM ai_global_budget WHERE month = '2027-01'",
		).first<{ used_microdollars: number; free_used_microdollars: number }>();
		expect(beforeBudget).not.toBeNull();

		const withdrawal = duringBatch(cookie, "after", 1);
		let releaseWrites = 0;
		const flakyDB = new Proxy(withdrawal.DB, {
			get(target, name) {
				if (name === "prepare") {
					return (sql: string) => {
						const stmt = target.prepare(sql);
						if (
							sql.includes("UPDATE ai_global_budget") &&
							sql.includes("MAX(0,")
						) {
							return new Proxy(stmt, {
								get(sTarget, sName) {
									if (sName === "bind") {
										return (...args: unknown[]) => {
											const bound = sTarget.bind(...args);
											return new Proxy(bound, {
												get(bTarget, bName) {
													if (bName === "run") {
														return async () => {
															releaseWrites += 1;
															if (releaseWrites === 1) {
																throw new Error("transient D1 write error");
															}
															return bTarget.run();
														};
													}
													const v = Reflect.get(bTarget, bName);
													return typeof v === "function" ? v.bind(bTarget) : v;
												},
											});
										};
									}
									const v = Reflect.get(sTarget, sName);
									return typeof v === "function" ? v.bind(sTarget) : v;
								},
							});
						}
						return stmt;
					};
				}
				const value = Reflect.get(target, name);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});

		const result = await call("/api/ai/quiz", {
			method: "POST",
			cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
			bindings: { DB: flakyDB },
		});
		expect(withdrawal.status()).toBe(200);
		expect(chats).toHaveLength(0);
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "ai_consent_required" });
		expect(releaseWrites).toBe(2);

		const afterBudget = await env.DB.prepare(
			"SELECT used_microdollars, free_used_microdollars FROM ai_global_budget WHERE month = '2027-01'",
		).first<{ used_microdollars: number; free_used_microdollars: number }>();
		expect(afterBudget).toEqual(beforeBudget);
		const actions = await env.DB.prepare(
			"SELECT state FROM ai_actions WHERE account_id = ?1",
		)
			.bind(accountId)
			.all<{ state: string }>();
		expect(actions.results).toEqual([]);
	});

	it("refuses AI without valid permission, isolates Accounts and features, and stops sends after withdrawal", async () => {
		const accountA = await makeAccount("perm-a@example.com", { plus: true });
		const accountB = await makeAccount("perm-b@example.com", { plus: true });

		// Refused before granting.
		const noPerm = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(noPerm.status).toBe(403);
		expect(await noPerm.json()).toEqual({ error: "ai_consent_required" });
		expect(chats).toHaveLength(0);

		// Grant quiz for Account A.
		const granted = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: accountA.accountId,
				revision: 0,
			}),
		});
		expect(granted.status).toBe(200);

		// Account B is still refused (per-Account!).
		const bUsage = await call("/api/ai/usage?kind=quiz", {
			cookie: accountB.cookie,
		});
		expect(await bUsage.json()).toMatchObject({ permission: false });
		const bQuiz = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountB.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(bQuiz.status).toBe(403);
		expect(await bQuiz.json()).toEqual({ error: "ai_consent_required" });

		// Reminder for Account A is still refused (per-feature!).
		await env.FLAGS_KV.put("ai_reminder", "on");
		const aReminder = await call("/api/ai/reminder", {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(aReminder.status).toBe(403);
		expect(await aReminder.json()).toEqual({ error: "ai_consent_required" });

		// Quiz for Account A succeeds and carries machine-readable provenance.
		const ok = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(ok.status).toBe(200);
		const body = (await ok.json()) as { provenance: Record<string, unknown> };
		expect(body.provenance).toEqual({
			schema: AI_PROVENANCE_SCHEMA,
			aiGenerated: true,
			kind: "quiz",
			generator: "speeedy",
			model: "deepseek/deepseek-v4.1-flash-1214",
			generatedAt: new Date(NOW).toISOString(),
			generatedFields: ["questions.q", "questions.options"],
			quotedFields: ["questions.evidence"],
		});

		// Withdraw permission mid-way: later sends are refused immediately.
		const withdrawn = await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind: "quiz", state: "withdrawn" }),
		});
		expect(withdrawn.status).toBe(200);
		const afterUsage = await call("/api/ai/usage?kind=quiz", {
			cookie: accountA.cookie,
		});
		expect(await afterUsage.json()).toMatchObject({ permission: false });

		const afterWithdraw = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(afterWithdraw.status).toBe(403);
		expect(await afterWithdraw.json()).toEqual({
			error: "ai_consent_required",
		});
		expect(chats).toHaveLength(1);

		// A stale notice version in DB also refuses AI.
		await env.DB.prepare(
			`UPDATE ai_permissions SET state = 'granted', notice_version = 'old-v0'
			 WHERE account_id = ?1 AND kind = 'quiz'`,
		)
			.bind(accountA.accountId)
			.run();
		const stale = await call("/api/ai/quiz", {
			method: "POST",
			cookie: accountA.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(stale.status).toBe(403);
		expect(await stale.json()).toEqual({ error: "ai_consent_required" });
	});

	it("rechecks permission before a retry so withdrawing mid-way stops a second send", async () => {
		const account = await makeAccount("retry-withdraw@example.com");
		await call(AI_PERMISSION_PATH, {
			method: "POST",
			cookie: account.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "quiz",
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION.quiz,
				accountId: account.accountId,
				revision: 0,
			}),
		});
		let attempts = 0;
		network.use(
			http.post(CHAT, async ({ request }) => {
				attempts += 1;
				chats.push({ body: (await request.json()) as Record<string, unknown> });
				if (attempts === 1) {
					// Reader withdraws permission while attempt 1 is in flight, and attempt 1 returns bad JSON.
					await env.DB.prepare(
						"UPDATE ai_permissions SET state = 'withdrawn', changed_at = ?2 WHERE account_id = ?1 AND kind = 'quiz'",
					)
						.bind(account.accountId, NOW + 1000)
						.run();
					return HttpResponse.json({
						id: "gen-bad-1",
						choices: [{ message: { role: "assistant", content: "not json" } }],
						usage: { prompt_tokens: 900, completion_tokens: 100, cost: 0.0001 },
					});
				}
				return HttpResponse.json({
					id: "gen-good-2",
					choices: [{ message: { role: "assistant", content: goodQuiz() } }],
					usage: { prompt_tokens: 900, completion_tokens: 700, cost: 0.0004 },
				});
			}),
		);
		const res = await call("/api/ai/quiz", {
			method: "POST",
			cookie: account.cookie,
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage: PASSAGE, language: "en" }),
		});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ error: "ai_consent_required" });
		// Only attempt 1 ran; attempt 2 never sent the passage again.
		expect(attempts).toBe(1);
	});
});
