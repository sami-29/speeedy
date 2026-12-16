import { expect, it } from "vitest";
import { readVoiceHours } from "../src/lib/voice/voice-hours.ts";

it.each([
	["cal:2026-12", 44640, "1 Jan", false],
	["sub:1796256000000", 64800, "3 Dec", true],
])(
	"uses the Worker's billing period %s and warns at 18 hours",
	async (periodKey, usedSeconds, reset, warn) => {
		const hours = await readVoiceHours(async () =>
			Response.json({ periodKey, usedSeconds, limitSeconds: 72000 }),
		);
		expect(hours).toEqual({ used: usedSeconds / 3600, limit: 20, reset, warn });
	},
);

it("does not show a Voice Hours meter for free accounts or an unreadable period", async () => {
	for (const usage of [
		{ periodKey: "cal:2026-10", usedSeconds: 0, limitSeconds: 0 },
		{ periodKey: "sub:bad", usedSeconds: 5, limitSeconds: 72000 },
	]) {
		expect(
			await readVoiceHours(async () => Response.json(usage)),
		).toBeUndefined();
	}
});
