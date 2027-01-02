// Plans as data. This is the only module that names a plan. Everything else asks
// `hasFeature(account, feature)` or `limit(account, name)`; a test fails on any direct
// plan check elsewhere. The Worker's entitlement row (#46, #48) names the plan; the app
// reads the resulting features and limits from the Worker with `readPlan`.

export const PLAN_IDS = ["free", "plus"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const FEATURES = [
	"sync",
	"serverVoices",
	"customThemes",
	"course",
	"aiReading",
	"aiCatchUp",
	"typing",
] as const;
export type Feature = (typeof FEATURES)[number];

export const LIMIT_NAMES = [
	"voiceHoursPerMonth",
	"syncBytes",
	"syncDocumentBytes",
	"aiActionsPerDay",
	"aiActionsPerMonth",
] as const;
export type LimitName = (typeof LIMIT_NAMES)[number];

export const PROVIDERS = ["polar", "stripe"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface Price {
	/** The provider's product or price ID. Placeholders until the provider tickets land. */
	productId: string;
	usdCents: number;
}

/**
 * The first-year annual price during the launch window: a provider discount applied once,
 * to annual only, so the second year renews at the annual price. The Worker pre-applies it
 * only in the window (LAUNCH_DISCOUNT_UNTIL) and only for an Account that never paid; the
 * rest is the discount's own settings in the provider's dashboard, which must be:
 * duration once, products limited to annual, `ends_at` equal to LAUNCH_DISCOUNT_UNTIL, at
 * most 1 redemption per customer, and no code.
 */
export interface LaunchDiscount {
	/** The provider's discount ID. A placeholder until the provider tickets land. */
	discountId: string;
	usdCents: number;
}

/**
 * The last moment of the launch price, in UTC. Checkout gives it only before this moment, and
 * the home page, `/plus` and the Terms read their dates from here. `worker/wrangler.jsonc`
 * carries the same value as `LAUNCH_DISCOUNT_UNTIL`, and a test fails if the two differ.
 */
export const LAUNCH_DISCOUNT_UNTIL = "2027-01-16T23:59:59Z";

/**
 * Whether the launch price is on at `now`: `until` is a moment still to come. At the moment
 * itself it is off, on the pages as at checkout. An empty or unreadable `until` means no
 * launch price. The Worker passes its own `env.LAUNCH_DISCOUNT_UNTIL`.
 */
export function launchOfferOpen(
	now: number,
	until: string = LAUNCH_DISCOUNT_UNTIL,
): boolean {
	const end = Date.parse(until);
	return Number.isFinite(end) && now < end;
}

export interface ProviderPrices {
	monthly: Price;
	annual: Price;
	annualLaunch: LaunchDiscount;
}

export interface Plan {
	features: Readonly<Record<Feature, boolean>>;
	limits: Readonly<Record<LimitName, number>>;
	/** Fraction of the global monthly AI budget this plan may use (0.5 for free, 1 for plus). */
	aiBudgetShare: number;
	prices: Readonly<Partial<Record<Provider, ProviderPrices>>>;
}

export const PLANS = {
	free: {
		features: {
			sync: false,
			serverVoices: false,
			customThemes: false,
			course: false,
			// Quiz me (ticket 159): free with an Account, 3 a day. Catch me up stays Plus only.
			aiReading: true,
			aiCatchUp: false,
			// Retype and Dictation: Plus, after the first 1,000 words of each document.
			typing: false,
		},
		limits: {
			voiceHoursPerMonth: 0,
			syncBytes: 0,
			syncDocumentBytes: 0,
			aiActionsPerDay: 3,
			aiActionsPerMonth: 0,
		},
		aiBudgetShare: 0.5,
		prices: {},
	},
	plus: {
		features: {
			sync: true,
			serverVoices: true,
			customThemes: true,
			course: true,
			// Quiz me and Catch me up (tickets 116 to 120, 159). Each stays behind its own server
			// switch and app flag (`quiz_me`, `catch_up`).
			aiReading: true,
			aiCatchUp: true,
			// Retype and Dictation, one feature (tickets 123, 126).
			typing: true,
		},
		limits: {
			voiceHoursPerMonth: 20,
			syncBytes: 1_000_000_000,
			syncDocumentBytes: 100_000_000,
			aiActionsPerDay: 0,
			// Quizzes and reminders together, over the month Voice Hours use (ticket 101, 159).
			aiActionsPerMonth: 300,
		},
		aiBudgetShare: 1,
		// Product and discount IDs are placeholders. The real ones come from the Polar and Stripe
		// dashboards (a human step) and are not secrets.
		prices: {
			polar: {
				monthly: {
					productId: "81fcf9b8-150c-4a76-9e3c-c96afef6e668",
					usdCents: 600,
				},
				annual: {
					productId: "3a7864dc-57f3-4763-a253-335aaebbd3ed",
					usdCents: 6000,
				},
				annualLaunch: {
					discountId: "f2852a06-8a91-4211-8111-e2ce6a20e21b",
					usdCents: 4000,
				},
			},
			stripe: {
				monthly: {
					productId: "stripe_plus_monthly_placeholder",
					usdCents: 600,
				},
				annual: { productId: "stripe_plus_annual_placeholder", usdCents: 6000 },
				annualLaunch: {
					discountId: "stripe_plus_annual_launch_placeholder",
					usdCents: 4000,
				},
			},
		},
	},
} as const satisfies Record<PlanId, Plan>;

/** What the Worker's entitlement row says about an Account. */
export interface Entitlement {
	plan: PlanId;
	status: "active" | "ended";
	/**
	 * Voice Hours a month the owner gave this Account on top of its plan's (ticket 102). They
	 * count only while the plan has Server Voices.
	 */
	extraVoiceHours?: number;
}

/** The part of an Account that plan lookups read. No Account means the free plan. */
export type EntitlementAccount =
	| { entitlement: Entitlement }
	| null
	| undefined;

function isPlanId(value: unknown): value is PlanId {
	return (
		typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value)
	);
}

function planIdFor(account: EntitlementAccount): PlanId {
	const entitlement = account?.entitlement;
	if (entitlement?.status === "active" && isPlanId(entitlement.plan)) {
		return entitlement.plan;
	}
	return "free";
}

export function hasFeature(
	account: EntitlementAccount,
	feature: Feature,
): boolean {
	return PLANS[planIdFor(account)].features[feature];
}

/** Largest grant accepted by the extra_voice_hours check in migration 0013. */
export const MAX_EXTRA_VOICE_HOURS = 200;

/** The Account's extra Voice Hours, or 0 without Server Voices or for an unreadable value. */
function extraVoiceHours(account: EntitlementAccount): number {
	if (!hasFeature(account, "serverVoices")) return 0;
	const extra = account?.entitlement.extraVoiceHours ?? 0;
	return Number.isFinite(extra) && extra > 0
		? Math.min(extra, MAX_EXTRA_VOICE_HOURS)
		: 0;
}

function limitsFor(account: EntitlementAccount): Record<LimitName, number> {
	const limits = PLANS[planIdFor(account)].limits;
	return {
		...limits,
		voiceHoursPerMonth: limits.voiceHoursPerMonth + extraVoiceHours(account),
	};
}

export function limit(account: EntitlementAccount, name: LimitName): number {
	return limitsFor(account)[name];
}

/** Share of the global monthly AI budget this Account's plan may spend (0.5 free, 1 Plus). */
export function aiBudgetShare(account: EntitlementAccount): number {
	return PLANS[planIdFor(account)].aiBudgetShare;
}

/** What the Worker tells the app about the current Account. No prices or product IDs. */
export interface PlanSnapshot {
	plan: PlanId;
	features: Record<Feature, boolean>;
	limits: Record<LimitName, number>;
}

export function planSnapshot(account: EntitlementAccount): PlanSnapshot {
	const plan = planIdFor(account);
	return {
		plan,
		features: { ...PLANS[plan].features },
		limits: limitsFor(account),
	};
}

export function snapshotHasFeature(
	snapshot: PlanSnapshot,
	feature: Feature,
): boolean {
	return snapshot.features[feature];
}

export function snapshotLimit(snapshot: PlanSnapshot, name: LimitName): number {
	return snapshot.limits[name];
}

export const PLAN_PATH = "/api/plan";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanSnapshot(value: unknown): value is PlanSnapshot {
	if (!isRecord(value) || !isPlanId(value.plan)) return false;
	const { features, limits } = value;
	if (!isRecord(features) || !isRecord(limits)) return false;
	return (
		FEATURES.every((name) => typeof features[name] === "boolean") &&
		LIMIT_NAMES.every((name) => {
			const amount = limits[name];
			return (
				typeof amount === "number" && Number.isFinite(amount) && amount >= 0
			);
		})
	);
}

/** The slice of `fetch` that `readPlan` needs. The app passes the global `fetch`. */
export type FetchLike = (
	input: string,
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * The app's read of the current Account's plan. Any failure (offline, error status, a body
 * that is not a plan) gives the free plan, so a broken endpoint never unlocks a feature.
 */
export async function readPlan(fetchImpl: FetchLike): Promise<PlanSnapshot> {
	return (await fetchPlan(fetchImpl)) ?? planSnapshot(null);
}

/** Support messages need a confirmed answer, even for a signed-out reader. */
export async function readPlusStatus(
	fetchImpl: FetchLike,
): Promise<boolean | null> {
	const snapshot = await fetchPlan(fetchImpl);
	return snapshot ? snapshot.plan === "plus" : null;
}

async function fetchPlan(fetchImpl: FetchLike): Promise<PlanSnapshot | null> {
	try {
		const response = await fetchImpl(PLAN_PATH);
		if (!response.ok) return null;
		const body: unknown = await response.json();
		return isPlanSnapshot(body) ? body : null;
	} catch {
		return null;
	}
}

/** A failed check offers a retry instead of directing a paying reader to Plus. */
export async function readFeature(
	fetchImpl: FetchLike,
	feature: Feature,
): Promise<boolean | null> {
	const snapshot = await fetchPlan(fetchImpl);
	return snapshot ? snapshotHasFeature(snapshot, feature) : null;
}
