// Seam: the plans module's public functions. Run with: pnpm --filter @speeedy/contracts test:unit
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
	aiBudgetShare,
	type EntitlementAccount,
	hasFeature,
	limit,
	PLANS,
	planSnapshot,
} from "../src/plans.ts";

// A stub entitlement. The real one arrives with Accounts (#46, #48).
const plusAccount: EntitlementAccount = {
	entitlement: { plan: "plus", status: "active" },
};
const endedPlus: EntitlementAccount = {
	entitlement: { plan: "plus", status: "ended" },
};

describe("the plans table", () => {
	it("holds exactly free and plus", () => {
		assert.deepEqual(Object.keys(PLANS).sort(), ["free", "plus"]);
	});

	it("gives plus 20 Voice Hours a month, 1 GB of sync and 100 MB per synced document", () => {
		assert.equal(PLANS.plus.limits.voiceHoursPerMonth, 20);
		assert.equal(PLANS.plus.limits.syncBytes, 1_000_000_000);
		assert.equal(PLANS.plus.limits.syncDocumentBytes, 100_000_000);
	});

	it("gives free 3 daily AI uses (Quiz me only) and half the budget, and plus 300 monthly AI uses with no daily limit", () => {
		assert.equal(PLANS.free.limits.aiActionsPerDay, 3);
		assert.equal(PLANS.free.limits.aiActionsPerMonth, 0);
		assert.equal(PLANS.free.features.aiReading, true);
		assert.equal(PLANS.free.features.aiCatchUp, false);
		assert.equal(aiBudgetShare(null), 0.5);

		assert.equal(PLANS.plus.limits.aiActionsPerDay, 0);
		assert.equal(PLANS.plus.limits.aiActionsPerMonth, 300);
		assert.equal(PLANS.plus.features.aiReading, true);
		assert.equal(PLANS.plus.features.aiCatchUp, true);
		assert.equal(aiBudgetShare(plusAccount), 1);

		assert.equal(hasFeature(endedPlus, "aiReading"), true);
		assert.equal(hasFeature(endedPlus, "aiCatchUp"), false);
		assert.equal(limit(endedPlus, "aiActionsPerDay"), 3);
		assert.equal(limit(endedPlus, "aiActionsPerMonth"), 0);
		assert.equal(aiBudgetShare(endedPlus), 0.5);
	});

	it("gives plus Sync and Server Voices, and free neither", () => {
		assert.equal(PLANS.plus.features.sync, true);
		assert.equal(PLANS.plus.features.serverVoices, true);
		assert.equal(PLANS.free.features.sync, false);
		assert.equal(PLANS.free.features.serverVoices, false);
	});

	it("puts typing on plus only, as one feature for Retype and Dictation", () => {
		assert.equal(PLANS.plus.features.typing, true);
		assert.equal(PLANS.free.features.typing, false);
		assert.equal(hasFeature(plusAccount, "typing"), true);
		assert.equal(hasFeature(null, "typing"), false);
		assert.equal(hasFeature(endedPlus, "typing"), false);
	});

	it("prices plus per provider: $6 monthly, $60 annual, $40 annual in the launch window", () => {
		for (const provider of ["polar", "stripe"] as const) {
			const prices = PLANS.plus.prices[provider];
			assert.ok(prices, `plus has prices for ${provider}`);
			assert.equal(prices.monthly.usdCents, 600);
			assert.equal(prices.annual.usdCents, 6000);
			assert.equal(prices.annualLaunch.usdCents, 4000);
		}
	});

	it("gives every price a non-empty provider product or discount ID, all different", () => {
		const ids: string[] = [];
		for (const prices of Object.values(PLANS.plus.prices)) {
			for (const id of [
				prices.monthly.productId,
				prices.annual.productId,
				prices.annualLaunch.discountId,
			]) {
				assert.equal(typeof id, "string");
				assert.notEqual(id.length, 0);
				ids.push(id);
			}
		}
		assert.equal(ids.length, 6);
		assert.equal(new Set(ids).size, ids.length);
	});

	it("sells no prices for free", () => {
		assert.deepEqual(PLANS.free.prices, {});
	});
});

describe("hasFeature and limit", () => {
	it("apply the free plan when there is no Account", () => {
		for (const account of [null, undefined]) {
			assert.equal(hasFeature(account, "sync"), false);
			assert.equal(hasFeature(account, "serverVoices"), false);
			assert.equal(limit(account, "voiceHoursPerMonth"), 0);
			assert.equal(limit(account, "syncBytes"), 0);
			assert.equal(limit(account, "syncDocumentBytes"), 0);
		}
	});

	it("apply the plus plan to an Account with an active plus entitlement", () => {
		assert.equal(hasFeature(plusAccount, "sync"), true);
		assert.equal(hasFeature(plusAccount, "serverVoices"), true);
		assert.equal(limit(plusAccount, "voiceHoursPerMonth"), 20);
		assert.equal(limit(plusAccount, "syncBytes"), 1_000_000_000);
		assert.equal(limit(plusAccount, "syncDocumentBytes"), 100_000_000);
	});

	it("apply the free plan once the entitlement has ended", () => {
		assert.equal(hasFeature(endedPlus, "sync"), false);
		assert.equal(limit(endedPlus, "voiceHoursPerMonth"), 0);
	});

	it("apply the free plan to an entitlement naming a plan that does not exist", () => {
		const unknown = {
			entitlement: { plan: "gold", status: "active" },
		} as unknown as EntitlementAccount;
		assert.equal(hasFeature(unknown, "sync"), false);
		assert.equal(limit(unknown, "syncBytes"), 0);
	});

	it("add an Account's extra Voice Hours to the plus plan's hours, and to no other limit", () => {
		const extra: EntitlementAccount = {
			entitlement: { plan: "plus", status: "active", extraVoiceHours: 10 },
		};
		assert.equal(limit(extra, "voiceHoursPerMonth"), 30);
		assert.equal(limit(extra, "syncBytes"), 1_000_000_000);
		assert.equal(limit(extra, "syncDocumentBytes"), 100_000_000);
	});

	it("give extra Voice Hours nothing without Plus", () => {
		const ended: EntitlementAccount = {
			entitlement: { plan: "plus", status: "ended", extraVoiceHours: 10 },
		};
		const free: EntitlementAccount = {
			entitlement: { plan: "free", status: "active", extraVoiceHours: 10 },
		};
		assert.equal(limit(ended, "voiceHoursPerMonth"), 0);
		assert.equal(limit(free, "voiceHoursPerMonth"), 0);
	});

	it("cap extra Voice Hours at 200 even if the stored value is larger", () => {
		const account: EntitlementAccount = {
			entitlement: { plan: "plus", status: "active", extraVoiceHours: 100000 },
		};
		assert.equal(limit(account, "voiceHoursPerMonth"), 220);
	});

	it("never take hours away for a negative or unreadable extra", () => {
		for (const extraVoiceHours of [-5, Number.NaN, Number.NEGATIVE_INFINITY]) {
			const odd: EntitlementAccount = {
				entitlement: { plan: "plus", status: "active", extraVoiceHours },
			};
			assert.equal(limit(odd, "voiceHoursPerMonth"), 20);
		}
	});

	it("do not read inherited object keys as plans", () => {
		const sneaky = {
			entitlement: { plan: "constructor", status: "active" },
		} as unknown as EntitlementAccount;
		assert.equal(hasFeature(sneaky, "sync"), false);
	});
});

describe("planSnapshot", () => {
	it("is the free plan's features and limits for no Account", () => {
		assert.deepEqual(planSnapshot(null), {
			plan: "free",
			features: {
				sync: false,
				serverVoices: false,
				customThemes: false,
				course: false,
				aiReading: true,
				aiCatchUp: false,
				typing: false,
			},
			limits: {
				voiceHoursPerMonth: 0,
				syncBytes: 0,
				syncDocumentBytes: 0,
				aiActionsPerDay: 3,
				aiActionsPerMonth: 0,
			},
		});
	});

	it("is the plus plan's features and limits for an active plus entitlement", () => {
		assert.deepEqual(planSnapshot(plusAccount), {
			plan: "plus",
			features: {
				sync: true,
				serverVoices: true,
				customThemes: true,
				course: true,
				aiReading: true,
				aiCatchUp: true,
				typing: true,
			},
			limits: {
				voiceHoursPerMonth: 20,
				syncBytes: 1_000_000_000,
				syncDocumentBytes: 100_000_000,
				aiActionsPerDay: 0,
				aiActionsPerMonth: 300,
			},
		});
	});

	it("counts an Account's extra Voice Hours in its Voice Hours limit", () => {
		const snapshot = planSnapshot({
			entitlement: { plan: "plus", status: "active", extraVoiceHours: 2.5 },
		});
		assert.deepEqual(snapshot.limits, {
			voiceHoursPerMonth: 22.5,
			syncBytes: 1_000_000_000,
			syncDocumentBytes: 100_000_000,
			aiActionsPerDay: 0,
			aiActionsPerMonth: 300,
		});
		assert.equal(
			planSnapshot({
				entitlement: { plan: "plus", status: "ended", extraVoiceHours: 2.5 },
			}).limits.voiceHoursPerMonth,
			0,
		);
	});

	it("carries no prices or product IDs", () => {
		const text = JSON.stringify(planSnapshot(plusAccount));
		assert.equal(text.includes("price"), false);
		assert.equal(text.includes("product"), false);
	});
});
