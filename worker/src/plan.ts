import { planSnapshot } from "@speeedy/contracts";
import { requireSession } from "./auth";
import { entitlementOf } from "./billing";
import { json } from "./respond";

/**
 * GET /api/plan: the current Account's features and limits. Signed out is the free plan.
 * Signed in, the answer also restarts the session cookie's year.
 */
export async function handlePlan(
	request: Request,
	env: Env,
): Promise<Response> {
	if (request.method !== "GET") {
		return json(405, { error: "method_not_allowed" }, { allow: "GET" });
	}
	const signedIn = await requireSession(request);
	if (!signedIn) return json(200, planSnapshot(null));
	const entitlement = await entitlementOf(env, signedIn.account.id);
	return json(200, planSnapshot(entitlement ? { entitlement } : null), {
		"set-cookie": signedIn.cookie,
	});
}
