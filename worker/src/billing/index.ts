import { clock, confirmAdult, requireSession } from "../auth";
import { readJson } from "../body";
import { json, notFound } from "../respond";
import { refuseCrossSite } from "../same-site";
import { createServerEvents } from "../server-events";
import {
	applyBillingEvent,
	hasPaid,
	isActive,
	recordCheckout,
	subscriptionProvider,
} from "./entitlement";
import { polarProvider } from "./polar";
import { type BillingProvider, ProviderError } from "./provider";

export { entitlementOf, isActive } from "./entitlement";

const DAY_MS = 24 * 60 * 60 * 1000;
/** An unpaid checkout is given up this long after it was opened (auth's 7 days, again). */
const CHECKOUT_HOLD_MS = 7 * DAY_MS;
/** Provider reads per cron run, for each job: Polar's API limit is shared with webhooks. */
const SWEEP_BATCH = 10;
/** An overdue entitlement is asked about at most this often. */
const RECHECK_MS = 60 * 60 * 1000;

const PROVIDERS = new Map<string, (env: Env) => BillingProvider>([
	["polar", polarProvider],
]);

function providerNamed(
	env: Env,
	name: string | undefined,
): BillingProvider | null {
	const make = name === undefined ? undefined : PROVIDERS.get(name);
	return make ? make(env) : null;
}

/**
 * Auth's hook for an Account's new email address: each provider that holds a Customer for
 * it takes the address. A provider failure leaves the change made; the Customer keeps the old
 * address until the next change.
 */
export async function customerEmailChanged(
	env: Env,
	accountId: string,
	email: string,
): Promise<void> {
	const { results } = await env.DB.prepare(
		`SELECT provider FROM billing_customers WHERE account_id = ?1
		 UNION SELECT provider FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.all<{ provider: string }>();
	for (const { provider: name } of results) {
		try {
			await providerNamed(env, name)?.updateCustomerEmail(accountId, email);
		} catch (error) {
			if (!(error instanceof ProviderError)) throw error;
		}
	}
}

/**
 * `/api/billing/webhook/<provider>`: the provider tells Speeedy a subscription changed. It is
 * answered only after the entitlement is written, so a failure gets a 5xx and a retry.
 */
async function webhook(
	request: Request,
	env: Env,
	name: string | undefined,
): Promise<Response> {
	const provider = providerNamed(env, name);
	if (!provider) return notFound();
	try {
		const parsed = await provider.parseWebhook(request);
		if (!parsed.verified)
			return parsed.tooLarge
				? json(413, { error: "too_large" })
				: json(403, { error: "bad_signature" });
		if (parsed.event) await applyBillingEvent(env, provider.name, parsed.event);
		return json(202, { ok: true });
	} catch (error) {
		if (error instanceof ProviderError)
			return json(502, { error: "provider_failed" });
		throw error;
	}
}

/**
 * Whether this Account and this IP may make another checkout or portal call this minute.
 * The IP is the limiter's key only; it is never stored.
 */
async function withinLimit(request: Request, env: Env, accountId: string) {
	const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
	const [byAccount, byIp] = await Promise.all([
		env.BILLING_LIMITER.limit({ key: `account:${accountId}` }),
		env.BILLING_LIMITER.limit({ key: `ip:${ip}` }),
	]);
	return byAccount.success && byIp.success;
}

/** Whether the launch price is on now: LAUNCH_DISCOUNT_UNTIL is a moment still to come. */
function launchWindowOpen(env: Env, now: number): boolean {
	const until = Date.parse(env.LAUNCH_DISCOUNT_UNTIL);
	return Number.isFinite(until) && now < until;
}

/**
 * `/api/billing/checkout`: a hosted checkout for the signed-in Account, which must tick
 * 18+. The launch price is pre-applied in its window, for an Account that never had Plus.
 */
async function checkout(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
): Promise<Response> {
	// Closed until Plus goes on sale (ticket 71), whatever the app shows: the Terms and the
	// privacy page cover paid Plus only from then. A preview opens it to test with Polar's
	// sandbox.
	// Typed as wrangler.jsonc's literal ""; a preview or secret sets it to "true".
	const open: string = env.CHECKOUT_OPEN;
	if (open !== "true") return json(403, { error: "not_on_sale" });
	const provider = providerNamed(env, env.BILLING_PROVIDER);
	if (!provider) return json(503, { error: "provider_unavailable" });
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const body = (await readJson(request, 1024)) as
		| { adult?: unknown }
		| undefined;
	if (body?.adult !== true) return json(400, { error: "adult_required" });
	const { account } = signedIn;
	if (!(await withinLimit(request, env, account.id)))
		return json(429, { error: "rate_limited" });
	if (await isActive(env, account.id))
		return json(
			409,
			{ error: "already_plus" },
			{ "set-cookie": signedIn.cookie },
		);
	const now = clock.now();
	await confirmAdult(env, account.id, now);
	const launchDiscount =
		launchWindowOpen(env, now) && !(await hasPaid(env, account.id));
	await recordCheckout(env, account.id, provider.name, now);
	let url: string;
	try {
		url = await provider.startCheckout({
			account,
			launchDiscount,
			successUrl: `${new URL(request.url).origin}/account/checkout/return`,
		});
	} catch (error) {
		if (error instanceof ProviderError)
			return json(502, { error: "provider_failed" });
		throw error;
	}
	createServerEvents(env, ctx).capture("checkout_started", {
		offer: launchDiscount ? "launch" : "standard",
	});
	return json(200, { url }, { "set-cookie": signedIn.cookie });
}

/**
 * `/api/billing/portal`: a fresh link into the provider's portal (cancel, card, invoices),
 * made at the click because the provider's links expire within the hour.
 */
async function portal(request: Request, env: Env): Promise<Response> {
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const headers = { "set-cookie": signedIn.cookie };
	if (!(await withinLimit(request, env, signedIn.account.id)))
		return json(429, { error: "rate_limited" });
	const held = await subscriptionProvider(env, signedIn.account.id);
	if (held === null) return json(404, { error: "no_subscription" }, headers);
	const provider = providerNamed(env, held);
	if (!provider) return json(503, { error: "provider_unavailable" }, headers);
	try {
		const url = await provider.openPortal(
			signedIn.account.id,
			`${new URL(request.url).origin}/account`,
		);
		return json(200, { url }, headers);
	} catch (error) {
		if (error instanceof ProviderError)
			return json(502, { error: "provider_failed" });
		throw error;
	}
}

/**
 * The cron's billing jobs, run before auth's sweep. Each asks the provider rather than trust
 * a webhook that may have been lost:
 * - An unpaid checkout opened 7 days ago or more: Plus running keeps the Account; otherwise
 *   the provider's customer is erased, so a later Account with the same email is not linked
 *   to it, and only then may auth delete the Account. A failed erase is tried next minute.
 * - Plus whose paid period has passed: the provider says whether it renewed or ended.
 */
export async function sweepBilling(env: Env, now: number): Promise<void> {
	const lapsed = await env.DB.prepare(
		`SELECT c.account_id, c.provider FROM billing_customers c
		 WHERE c.checkout_at <= ?1 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
		   WHERE b.account_id = c.account_id AND b.first_active_at IS NOT NULL)
		 ORDER BY c.checkout_at LIMIT ?2`,
	)
		.bind(now - CHECKOUT_HOLD_MS, SWEEP_BATCH)
		.all<{ account_id: string; provider: string }>();
	for (const row of lapsed.results) {
		const provider = providerNamed(env, row.provider);
		if (!provider) continue;
		try {
			const state = await provider.readState(row.account_id);
			if (state.status === "active") {
				await applyBillingEvent(env, provider.name, {
					kind: "changed",
					accountId: row.account_id,
					state,
					asOf: now,
				});
				continue;
			}
			await provider.eraseCustomer(row.account_id);
			await env.DB.prepare(
				"DELETE FROM billing_customers WHERE account_id = ?1",
			)
				.bind(row.account_id)
				.run();
		} catch (error) {
			if (!(error instanceof ProviderError)) throw error;
		}
	}

	const overdue = await env.DB.prepare(
		`SELECT account_id, provider FROM billing_entitlements
		 WHERE status = 'active' AND period_end <= ?1 AND as_of <= ?2
		 ORDER BY period_end LIMIT ?3`,
	)
		.bind(now, now - RECHECK_MS, SWEEP_BATCH)
		.all<{ account_id: string; provider: string }>();
	for (const row of overdue.results) {
		const provider = providerNamed(env, row.provider);
		if (!provider) continue;
		try {
			const state = await provider.readState(row.account_id);
			await applyBillingEvent(env, provider.name, {
				kind: "changed",
				accountId: row.account_id,
				state,
				asOf: now,
			});
		} catch (error) {
			if (!(error instanceof ProviderError)) throw error;
		}
	}
}

/** `/api/billing/<action>`: the billing module's routes. */
export async function handleBilling(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	path: string[],
): Promise<Response> {
	if (request.method !== "POST")
		return json(405, { error: "method_not_allowed" }, { allow: "POST" });
	const [action, name, ...rest] = path;
	// The provider posts webhooks from its own servers; they prove themselves by signature.
	if (action === "webhook" && rest.length === 0)
		return webhook(request, env, name);
	if (name !== undefined || (action !== "checkout" && action !== "portal"))
		return notFound();
	const refused = refuseCrossSite(request);
	if (refused) return refused;
	return action === "checkout"
		? checkout(request, env, ctx)
		: portal(request, env);
}
