import type { Provider } from "@speeedy/contracts";
import { clock, confirmAdult, requireSession } from "../auth";
import { readJson } from "../body";
import { json, notFound } from "../respond";
import { refuseCrossSite } from "../same-site";
import { createServerEvents } from "../server-events";
import {
	applyBillingEvent,
	entitlementOf,
	hasPaid,
	isActive,
} from "./entitlement";
import { polarProvider } from "./polar";
import { type BillingProvider, ProviderError } from "./provider";

export { entitlementOf, isActive } from "./entitlement";

function providerNamed(
	env: Env,
	name: string | undefined,
): BillingProvider | null {
	const providers: Partial<Record<Provider, () => BillingProvider>> = {
		polar: () => polarProvider(env),
	};
	return (name && providers[name as Provider]?.()) || null;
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
		if (!parsed.verified) return json(403, { error: "bad_signature" });
		if (parsed.event) await applyBillingEvent(env, provider.name, parsed.event);
		return json(202, { ok: true });
	} catch (error) {
		if (error instanceof ProviderError)
			return json(502, { error: "provider_failed" });
		throw error;
	}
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
	const signedIn = await requireSession(request);
	if (!signedIn) return json(401, { error: "signed_out" });
	const body = (await readJson(request, 1024)) as
		| { adult?: unknown }
		| undefined;
	if (body?.adult !== true) return json(400, { error: "adult_required" });
	const { account } = signedIn;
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
	const provider = polarProvider(env);
	let url: string;
	try {
		url = await provider.startCheckout({
			account,
			launchDiscount,
			successUrl: `${new URL(request.url).origin}/plus?checkout=done`,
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
	if (!(await entitlementOf(env, signedIn.account.id)))
		return json(404, { error: "no_subscription" }, headers);
	try {
		const url = await polarProvider(env).openPortal(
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
