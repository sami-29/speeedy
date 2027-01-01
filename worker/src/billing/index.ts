import { launchOfferOpen } from "@speeedy/contracts";
import {
	clock,
	confirmAdult,
	type EmailChanged,
	requireSession,
} from "../auth";
import { readJson } from "../body";
import { json, notFound } from "../respond";
import { refuseCrossSite } from "../same-site";
import { createServerEvents } from "../server-events";
import { alertStatement, raiseAlert } from "./alerts";
import {
	applyBillingEvent,
	hasPaid,
	isActive,
	recordCheckout,
	rememberCheckout,
	rememberedCheckout,
	subscriptionProvider,
} from "./entitlement";
import { HAD_PLUS } from "./history";
import { polarProvider } from "./polar";
import {
	type BillingProvider,
	NotRevoked,
	ProviderError,
	type SubscriptionState,
} from "./provider";
import { stripeProvider } from "./stripe";

export { entitlementOf, isActive } from "./entitlement";

/**
 * Erases this Account's Customer at every provider that holds a billing row for it (ticket 50,
 * ticket 51, issue 101). Ends any running subscription at the provider and deletes or
 * anonymizes the customer record. Throws `ProviderError` if a provider call fails so the caller
 * does not orphan a live paid subscription.
 */
export async function eraseAccountProviders(
	env: Env,
	accountId: string,
): Promise<void> {
	for (const { provider: name } of await accountProviders(env, accountId)) {
		const provider = providerNamed(env, name);
		if (provider) await provider.eraseCustomer(accountId);
	}
}

async function accountProviders(env: Env, accountId: string) {
	const { results } = await env.DB.prepare(
		`SELECT provider FROM billing_customers WHERE account_id = ?1
		 UNION SELECT provider FROM billing_entitlements WHERE account_id = ?1`,
	)
		.bind(accountId)
		.all<{ provider: string }>();
	return results;
}

/** Check every customer before erasing any of them. A checkout or renewal
 * during any provider call stops the remaining erasures. */
export async function eraseEndedProviders(
	env: Env,
	accountId: string,
	now: number,
	stillEnded: D1PreparedStatement,
): Promise<boolean> {
	const providers: BillingProvider[] = [];
	let clear = true;
	for (const { provider: name } of await accountProviders(env, accountId)) {
		const provider = providerNamed(env, name);
		if (!provider) {
			console.error("billing: unknown provider", {
				provider: name,
				account: accountId,
			});
			clear = false;
			continue;
		}
		if (!(await customerInactive(env, provider, accountId, now))) clear = false;
		providers.push(provider);
	}
	if (!clear) return false;
	for (const provider of providers) {
		if (!(await stillEnded.first())) return false;
		await provider.eraseCustomer(accountId);
	}
	return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** An unpaid checkout is given up this long after it was opened (auth's 7 days, again). */
const CHECKOUT_HOLD_MS = 7 * DAY_MS;
/** Provider reads per cron run, for each job: Polar's API limit is shared with webhooks. */
const SWEEP_BATCH = 10;
/**
 * A row the sweep has looked at waits this long before it is looked at again, behind every
 * row not yet looked at: an overdue entitlement, or a checkout it could not settle.
 */
const RECHECK_MS = 60 * 60 * 1000;
/** An open checkout is given again only while the reader still has this long to pay. */
const CHECKOUT_REUSE_MARGIN_MS = 60 * 60 * 1000;
/** A provider email sync that has not gone through is tried again this long after. */
const EMAIL_RETRY_MS = 10 * 60 * 1000;

const PROVIDERS = new Map<string, (env: Env) => BillingProvider>([
	["polar", polarProvider],
	["stripe", stripeProvider],
]);

function providerNamed(
	env: Env,
	name: string | undefined,
): BillingProvider | null {
	const make = name === undefined ? undefined : PROVIDERS.get(name);
	return make ? make(env) : null;
}

/**
 * Auth's hook for an Account's new email address: each provider that holds a Customer for it
 * takes the address. In the change's own transaction, the sync is owed and the open checkout
 * forgotten; after it, each owed sync is sent. A sync is owed until the provider takes it, so
 * one that fails, or never runs, is sent by the sweep.
 */
export function emailChangeHook(env: Env): EmailChanged {
	return {
		statements(accountId, email, now) {
			const moved =
				"EXISTS (SELECT 1 FROM auth_accounts WHERE id = ?1 AND lower(email) = lower(?2))";
			return [
				// An open checkout carries the old address, and Polar would link the payment to a
				// customer by it: the next click opens a new one.
				env.DB.prepare(
					`UPDATE billing_customers SET checkout_url = NULL
					 WHERE account_id = ?1 AND ${moved}`,
				).bind(accountId, email),
				env.DB.prepare(
					`INSERT INTO billing_email_syncs (account_id, provider, next_try_at)
					 SELECT ?1, provider, ?3 FROM (
					   SELECT provider FROM billing_customers WHERE account_id = ?1
					   UNION SELECT provider FROM billing_entitlements WHERE account_id = ?1)
					 WHERE ${moved}
					 ON CONFLICT (account_id, provider) DO UPDATE SET next_try_at = excluded.next_try_at`,
				).bind(accountId, email, now + EMAIL_RETRY_MS),
			];
		},
		async after(accountId, email) {
			const owed = await env.DB.prepare(
				"SELECT provider FROM billing_email_syncs WHERE account_id = ?1",
			)
				.bind(accountId)
				.all<{ provider: string }>();
			const now = clock.now();
			for (const { provider: name } of owed.results) {
				const provider = providerNamed(env, name);
				if (provider)
					await syncCustomerEmail(env, provider, accountId, email, now);
			}
		},
	};
}

/**
 * Sends the Account's address to the provider's Customer. The sync is owed no more once the
 * provider has it, unless the address has changed again since: then it stays owed, or is owed
 * again at once if the newer address's own sync finished first, so an older address that
 * reached the provider last is put right. A failure leaves it owed, for the sweep.
 */
async function syncCustomerEmail(
	env: Env,
	provider: BillingProvider,
	accountId: string,
	email: string,
	now: number,
): Promise<void> {
	try {
		await provider.updateCustomerEmail(accountId, email);
	} catch (error) {
		if (!(error instanceof ProviderError)) throw error;
		// The owner is alerted until a retry goes through; neither carries an address.
		console.error(
			"billing: provider did not take an Account's new email address",
			{ provider: provider.name, account: accountId },
		);
		await raiseAlert(
			env,
			{
				kind: "email_not_synced",
				provider: provider.name,
				ref: accountId,
				accountId,
			},
			now,
		);
		return;
	}
	await env.DB.batch([
		env.DB.prepare(
			"DELETE FROM billing_alerts WHERE kind = 'email_not_synced' AND provider = ?1 AND ref = ?2",
		).bind(provider.name, accountId),
		env.DB.prepare(
			"DELETE FROM billing_email_syncs WHERE account_id = ?1 AND provider = ?2",
		).bind(accountId, provider.name),
		env.DB.prepare(
			`INSERT INTO billing_email_syncs (account_id, provider, next_try_at)
			 SELECT id, ?2, ?4 FROM auth_accounts WHERE id = ?1 AND lower(email) != lower(?3)`,
		).bind(accountId, provider.name, email, now),
	]);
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
		if (error instanceof NotRevoked) {
			await raiseAlert(
				env,
				{
					kind: "not_revoked",
					provider: provider.name,
					ref: error.ref,
					accountId: error.accountId,
					status: error.status,
				},
				clock.now(),
			);
			// A 409 (subscription locked), a 5xx or a network error may clear on Polar's retry.
			if (error.final) return json(202, { ok: true });
		}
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

/**
 * Whether one more new checkout may be opened this minute for every Account together: a flood
 * limit only, set well above real traffic, which checkout reuse keeps to one new checkout
 * per Account a day. It is counted per Cloudflare location, so it does not cap the provider's
 * organization-wide limit; the per-Account and per-IP keys and reuse do most of that work.
 */
async function withinGlobalLimit(env: Env): Promise<boolean> {
	return (await env.BILLING_GLOBAL_LIMITER.limit({ key: "global" })).success;
}

/**
 * Whether the launch price is on now: LAUNCH_DISCOUNT_UNTIL is a moment still to come. The
 * same rule as the pages' (`launchOfferOpen`); wrangler.jsonc's value is the shared one.
 */
function launchWindowOpen(env: Env, now: number): boolean {
	return launchOfferOpen(now, env.LAUNCH_DISCOUNT_UNTIL);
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
	// Another click, another tab: the checkout already open, so one reader holds one checkout
	// and repeat calls cost the provider nothing.
	const already = await rememberedCheckout(
		env,
		account.id,
		provider.name,
		launchDiscount,
		now + CHECKOUT_REUSE_MARGIN_MS,
	);
	if (already)
		return json(200, { url: already }, { "set-cookie": signedIn.cookie });
	if (!(await withinGlobalLimit(env)))
		return json(429, { error: "rate_limited" });
	await recordCheckout(env, account.id, provider.name, now);
	let url: string;
	try {
		const opened = await provider.startCheckout({
			account,
			launchDiscount,
			successUrl: `${new URL(request.url).origin}/account/checkout/return`,
		});
		url = opened.url;
		// A provider that gives no expiry gets no second use.
		if (opened.expiresAt !== null)
			await rememberCheckout(env, account.id, now, {
				url,
				offerUntil: Math.min(opened.expiresAt, now + CHECKOUT_HOLD_MS),
				launch: launchDiscount,
				email: account.email,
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
	// No flood limit here: only an Account that holds a subscription row gets this far, and a
	// few such Accounts must not be able to shut every subscriber out of the portal.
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

/** One of the sweep's jobs: which rows it takes, and how it reads them. */
interface SweepJob {
	table: "billing_customers" | "billing_entitlements" | "billing_email_syncs";
	/** The columns that name one row. */
	key: string[];
	/** When the row may next be taken. */
	nextAt: "next_check_at" | "next_try_at";
	/** The rows that are due, as `due.<column>`; its values are `?3` onward. */
	due: string;
	order: string;
	returning: string;
}

/**
 * Takes up to SWEEP_BATCH due rows of a job, first in its order, and moves each one's next time
 * to `until` as it takes them, so an overlapping cron run cannot take the same rows and a row
 * that fails or is kept goes behind the rest. The SQL is built from the constants above only.
 */
async function claimBatch<T>(
	env: Env,
	{ table, key, nextAt, due, order, returning }: SweepJob,
	until: number,
	values: unknown[],
): Promise<T[]> {
	const { results } = await env.DB.prepare(
		`UPDATE ${table} SET ${nextAt} = ?1
		 WHERE (${key.join(", ")}) IN (SELECT ${key.map((k) => `due.${k}`).join(", ")}
		   FROM ${table} due WHERE ${due} ORDER BY ${order} LIMIT ?2)
		 RETURNING ${returning}`,
	)
		.bind(until, SWEEP_BATCH, ...values)
		.all<T>();
	return results;
}

/** Only a definite, empty subscription list permits automatic erasure. */
async function customerInactive(
	env: Env,
	provider: BillingProvider,
	accountId: string,
	now: number,
): Promise<boolean> {
	let state: SubscriptionState;
	try {
		state = await provider.readState(accountId);
	} catch (error) {
		if (!(error instanceof ProviderError)) throw error;
		await raiseAlert(
			env,
			{
				kind: "unreadable",
				provider: provider.name,
				ref: accountId,
				accountId,
			},
			now,
		);
		return false;
	}
	if (state.status === "active") {
		await applyBillingEvent(env, provider.name, {
			kind: "changed",
			accountId,
			state,
			asOf: now,
		});
	}
	if (state.unplaced.length) {
		console.error(
			"billing: kept a customer with subscriptions it cannot place",
			{ provider: provider.name, subscriptions: state.unplaced },
		);
		await env.DB.batch(
			state.unplaced.map((item) =>
				alertStatement(
					env,
					{
						kind: item.kind === "subscription" ? "unplaced" : "unreadable",
						provider: provider.name,
						ref: item.kind === "subscription" ? item.id : accountId,
						accountId,
					},
					now,
				),
			),
		);
		return false;
	}
	return state.status === "ended";
}

/**
 * The cron's billing jobs, run before auth's sweep. Each asks the provider rather than trust
 * a webhook that may have been lost:
 * - An unpaid checkout opened 7 days ago or more: Plus running keeps the Account. Nothing
 *   bought erases the provider's customer, so a later Account with the same email is not
 *   linked to it, and only then may auth delete the Account. Anything the adapter cannot
 *   place keeps the Account, and is logged for the owner.
 * - Plus whose paid period has passed: the provider says whether it renewed or ended.
 * Each job takes rows it has not looked at yet first. Taking a row moves it back by an hour,
 * so a row that fails or is kept never holds up the rows behind it.
 */
export async function sweepBilling(env: Env, now: number): Promise<void> {
	const cutoff = now - CHECKOUT_HOLD_MS;
	const lapsed = await claimBatch<{ account_id: string; provider: string }>(
		env,
		{
			table: "billing_customers",
			key: ["account_id"],
			nextAt: "next_check_at",
			due: `due.checkout_at <= ?3 AND (due.next_check_at IS NULL OR due.next_check_at <= ?4)
			  AND NOT EXISTS (SELECT 1 FROM billing_entitlements b
			    WHERE b.account_id = due.account_id AND ${HAD_PLUS})`,
			order: "COALESCE(due.next_check_at, 0), due.checkout_at",
			returning: "account_id, provider",
		},
		now + RECHECK_MS,
		[cutoff, now],
	);
	for (const row of lapsed) {
		const provider = providerNamed(env, row.provider);
		if (!provider) continue;
		try {
			if (!(await customerInactive(env, provider, row.account_id, now)))
				continue;
			// The provider was slow to answer: a checkout opened since keeps its customer.
			const stillLapsed = await env.DB.prepare(
				`SELECT 1 FROM billing_customers WHERE account_id = ?1 AND checkout_at <= ?2
					 AND NOT EXISTS (SELECT 1 FROM billing_entitlements b WHERE b.account_id = ?1 AND ${HAD_PLUS})`,
			)
				.bind(row.account_id, cutoff)
				.first();
			if (!stillLapsed) continue;
			await provider.eraseCustomer(row.account_id);
			// Only while the checkout is still the one read above: a checkout opened since keeps
			// its hold, and with it the Account.
			await env.DB.prepare(
				"DELETE FROM billing_customers WHERE account_id = ?1 AND checkout_at <= ?2",
			)
				.bind(row.account_id, cutoff)
				.run();
		} catch (error) {
			if (!(error instanceof ProviderError)) throw error;
		}
	}

	const overdue = await claimBatch<{ account_id: string; provider: string }>(
		env,
		{
			table: "billing_entitlements",
			key: ["account_id"],
			nextAt: "next_check_at",
			due: `due.status = 'active' AND due.period_end <= ?3 AND due.as_of <= ?4
			  AND (due.next_check_at IS NULL OR due.next_check_at <= ?3)`,
			order: "COALESCE(due.next_check_at, 0), due.period_end",
			returning: "account_id, provider",
		},
		now + RECHECK_MS,
		[now, now - RECHECK_MS],
	);
	for (const row of overdue) {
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

	const owed = await claimBatch<{
		account_id: string;
		provider: string;
		email: string | null;
	}>(
		env,
		{
			table: "billing_email_syncs",
			key: ["account_id", "provider"],
			nextAt: "next_try_at",
			due: "due.next_try_at <= ?3",
			order: "due.next_try_at",
			returning: `account_id, provider, (SELECT a.email FROM auth_accounts a
			  WHERE a.id = billing_email_syncs.account_id) AS email`,
		},
		now + EMAIL_RETRY_MS,
		[now],
	);
	for (const row of owed) {
		const provider = providerNamed(env, row.provider);
		if (provider && row.email !== null)
			await syncCustomerEmail(env, provider, row.account_id, row.email, now);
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
