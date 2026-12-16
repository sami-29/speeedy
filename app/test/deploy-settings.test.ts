import { describe, expect, it } from "vitest";
import {
	deploySettings,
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

	it("stops when no extension origin is set", () => {
		for (const file of ["", "SPEEEDY_EXTENSION_ORIGINS=  "]) {
			expect(() => deploySettings(file, {})).toThrow(
				/SPEEEDY_EXTENSION_ORIGINS.*--without-extensions/,
			);
		}
	});

	it("builds with no trusted extension when that is asked for", () => {
		const settings = deploySettings("", {}, { withoutExtensions: true });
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
