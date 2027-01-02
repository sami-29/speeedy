// Seam: the app's typed client for the Worker's plan endpoint.
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
	type FetchLike,
	planSnapshot,
	readFeature,
	readPlan,
	readPlusStatus,
	snapshotHasFeature,
	snapshotLimit,
} from "../src/plans.ts";

const FREE = {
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
};
const PLUS = {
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
};

function fetchReturning(
	body: unknown,
	init: ResponseInit = {},
): { fetch: FetchLike; urls: string[] } {
	const urls: string[] = [];
	const fake: FetchLike = async (input) => {
		urls.push(input);
		return Response.json(body, init);
	};
	return { fetch: fake, urls };
}

describe("readPlusStatus", () => {
	it("distinguishes a signed-out reader from a Plus reader", async () => {
		assert.equal(await readPlusStatus(fetchReturning(FREE).fetch), false);
		assert.equal(await readPlusStatus(fetchReturning(PLUS).fetch), true);
	});

	it("leaves the answer unknown on failure", async () => {
		for (const fetch of [
			async () => {
				throw new TypeError("offline");
			},
			fetchReturning(FREE, { status: 500 }).fetch,
			fetchReturning({ plan: "free" }).fetch,
			async () => new Response("not JSON"),
		]) {
			assert.equal(await readPlusStatus(fetch), null);
		}
	});
});

describe("readPlan", () => {
	it("asks /api/plan and returns the Worker's features and limits", async () => {
		const { fetch, urls } = fetchReturning(PLUS);
		const snapshot = await readPlan(fetch);
		assert.deepEqual(urls, ["/api/plan"]);
		assert.deepEqual(snapshot, PLUS);
		assert.equal(snapshotHasFeature(snapshot, "sync"), true);
		assert.equal(snapshotLimit(snapshot, "voiceHoursPerMonth"), 20);
	});

	it("reads the free plan with daily quizzes and no paid features", async () => {
		const snapshot = await readPlan(fetchReturning(FREE).fetch);
		assert.equal(snapshotHasFeature(snapshot, "aiReading"), true);
		assert.equal(snapshotHasFeature(snapshot, "aiCatchUp"), false);
		assert.equal(snapshotLimit(snapshot, "aiActionsPerDay"), 3);
		assert.equal(snapshotLimit(snapshot, "aiActionsPerMonth"), 0);
		assert.equal(snapshotHasFeature(snapshot, "serverVoices"), false);
		assert.equal(snapshotLimit(snapshot, "syncBytes"), 0);
	});

	it("falls back to the free plan when the request fails", async () => {
		const failing: FetchLike = async () => {
			throw new TypeError("offline");
		};
		assert.deepEqual(await readPlan(failing), FREE);
	});

	it("falls back to the free plan on an error status", async () => {
		const { fetch } = fetchReturning(PLUS, { status: 500 });
		assert.deepEqual(await readPlan(fetch), FREE);
	});

	it("falls back to the free plan when the body is not a plan", async () => {
		for (const body of [
			null,
			"plus",
			{},
			{ plan: "plus" },
			{
				...PLUS,
				features: {
					sync: "yes",
					serverVoices: true,
					customThemes: true,
					course: true,
					aiReading: true,
				},
			},
			{ ...PLUS, limits: { ...PLUS.limits, voiceHoursPerMonth: -1 } },
			{ ...PLUS, plan: "gold" },
		]) {
			const snapshot = await readPlan(fetchReturning(body).fetch);
			assert.deepEqual(snapshot, FREE, JSON.stringify(body));
		}
	});
});

for (const feature of [
	"course",
	"customThemes",
	"aiCatchUp",
	"typing",
] as const) {
	it(`allows ${feature} only with active Plus and distinguishes a failed check`, async () => {
		const check = (body: unknown) =>
			readFeature(fetchReturning(body).fetch, feature);
		assert.equal(
			await check(
				planSnapshot({ entitlement: { plan: "plus", status: "active" } }),
			),
			true,
		);
		assert.equal(await check(planSnapshot(null)), false);
		assert.equal(
			await check(
				planSnapshot({ entitlement: { plan: "plus", status: "ended" } }),
			),
			false,
		);
		assert.equal(
			await check({
				...PLUS,
				features: { ...PLUS.features, [feature]: undefined },
			}),
			null,
		);
		assert.equal(
			await readFeature(async () => {
				throw new TypeError("offline");
			}, feature),
			null,
		);
	});
}
