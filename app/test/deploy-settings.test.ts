import { planSnapshot } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import {
	deploySettings,
	missingFromPlan,
	originsMissingFrom,
} from "../scripts/deploy-settings.ts";

const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

describe("deploySettings", () => {
	it("takes the four settings from the file and reports them by name only", () => {
		const settings = deploySettings(
			[
				"# comment",
				`SPEEEDY_EXTENSION_ORIGINS=${ORIGIN}`,
				"SPEEEDY_CLASSIC_RETIREMENT_DATE=",
				'POSTHOG_CLI_API_KEY="phx_secret"',
				"POSTHOG_CLI_PROJECT_ID=123",
			].join("\n"),
			{ PATH: "/bin" },
		);
		expect(settings.env).toEqual({
			PATH: "/bin",
			SPEEEDY_EXTENSION_ORIGINS: ORIGIN,
			POSTHOG_CLI_API_KEY: "phx_secret",
			POSTHOG_CLI_PROJECT_ID: "123",
		});
		expect(settings.report).toEqual([
			"SPEEEDY_EXTENSION_ORIGINS: set",
			"SPEEEDY_CLASSIC_RETIREMENT_DATE: not set",
			"POSTHOG_CLI_API_KEY: set",
			"POSTHOG_CLI_PROJECT_ID: set",
		]);
		expect(settings.origins).toEqual([ORIGIN]);
	});

	it("ignores a setting left over in the shell, so the file alone decides", () => {
		const settings = deploySettings(`SPEEEDY_EXTENSION_ORIGINS=${ORIGIN}`, {
			POSTHOG_CLI_API_KEY: "from-shell",
		});
		expect(settings.env.POSTHOG_CLI_API_KEY).toBeUndefined();
	});

	it("never builds the e2e test project into a deploy", () => {
		const settings = deploySettings(`SPEEEDY_EXTENSION_ORIGINS=${ORIGIN}`, {
			SPEEEDY_E2E_PROJECTS: "1",
		});
		expect(settings.env.SPEEEDY_E2E_PROJECTS).toBeUndefined();
	});

	it("stops when no extension origin is set, after reporting every setting", () => {
		for (const file of ["", "SPEEEDY_EXTENSION_ORIGINS=  "]) {
			const settings = deploySettings(file, {});
			expect(settings.stop).toMatch(
				/SPEEEDY_EXTENSION_ORIGINS.*--without-extensions/,
			);
			expect(settings.report).toHaveLength(4);
		}
	});

	it("stops on an origin the Library would drop, so a typo cannot pass the build check", () => {
		const settings = deploySettings(
			`SPEEEDY_EXTENSION_ORIGINS=${ORIGIN},chrome-extension://typo`,
			{},
		);
		expect(settings.stop).toMatch(/entry 2 of 2/);
		expect(settings.stop).not.toContain("typo");
	});

	it("keeps the Firefox and ask: forms the Library takes", () => {
		const origins = [`ask:${ORIGIN}`, "moz-extension://*"];
		const settings = deploySettings(
			`SPEEEDY_EXTENSION_ORIGINS=${origins.join(" , ")}`,
			{},
		);
		expect(settings.stop).toBeUndefined();
		expect(settings.origins).toEqual(origins);
	});

	it("leaves the PostHog settings out of a dry run, so it uploads no source maps", () => {
		const settings = deploySettings(
			[
				`SPEEEDY_EXTENSION_ORIGINS=${ORIGIN}`,
				"POSTHOG_CLI_API_KEY=phx_secret",
				"POSTHOG_CLI_PROJECT_ID=123",
			].join("\n"),
			{},
			{ dryRun: true },
		);
		expect(settings.env.POSTHOG_CLI_API_KEY).toBeUndefined();
		expect(settings.env.POSTHOG_CLI_PROJECT_ID).toBeUndefined();
		expect(settings.report).toContain(
			"POSTHOG_CLI_API_KEY: set, left out of the dry run",
		);
	});

	it("builds with no trusted extension when that is asked for", () => {
		const settings = deploySettings("", {}, { withoutExtensions: true });
		expect(settings.stop).toBeUndefined();
		expect(settings.origins).toEqual([]);
	});
});

describe("originsMissingFrom", () => {
	it("names each origin that no built chunk holds", () => {
		const chunks = ['const a="chrome-extension://abc,moz-extension://*"', "x"];
		expect(
			originsMissingFrom(
				["chrome-extension://abc", "chrome-extension://def"],
				chunks,
			),
		).toEqual(["chrome-extension://def"]);
	});
});

describe("missingFromPlan", () => {
	const plan = planSnapshot(null);

	it("finds nothing missing in the answer this build's own Worker gives", () => {
		expect(missingFromPlan(plan)).toEqual([]);
	});

	it("names a feature and a limit that an older Worker does not know", () => {
		const { customThemes: _feature, ...features } = plan.features;
		const { syncBytes: _limit, ...limits } = plan.limits;
		expect(missingFromPlan({ ...plan, features, limits })).toEqual([
			"features.customThemes",
			"limits.syncBytes",
		]);
	});

	it("counts a value of the wrong type as missing, as the app does", () => {
		expect(
			missingFromPlan({ ...plan, features: { ...plan.features, sync: "no" } }),
		).toEqual(["features.sync"]);
	});

	it("allows a feature a newer Worker added", () => {
		expect(
			missingFromPlan({ ...plan, features: { ...plan.features, later: true } }),
		).toEqual([]);
	});

	it("refuses an answer that is not a plan", () => {
		for (const answer of [null, "<!doctype html>", [], {}]) {
			expect(missingFromPlan(answer)).toContain("features.sync");
		}
	});
});
