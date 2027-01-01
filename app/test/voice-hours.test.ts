import { expect, it } from "vitest";
import { readVoiceHours } from "../src/lib/voice/voice-hours.ts";

const HOUR = 3600;

it.each([
	["cal:2026-12", 44640, "1 Jan", false, 7.5],
	["sub:1796256000000", 64800, "3 Dec", true, 2],
])(
	"uses the Worker's billing period %s and warns at 18 of 20 hours",
	async (periodKey, usedSeconds, reset, warn, left) => {
		const hours = await readVoiceHours(async () =>
			Response.json({
				periodKey,
				usedSeconds,
				limitSeconds: 72000,
				account: "acc_1",
			}),
		);
		expect(hours).toEqual({
			used: usedSeconds / 3600,
			limit: 20,
			reset,
			warn,
			left,
			account: "acc_1",
		});
	},
);

async function withLimit(usedHours: number, limitHours: number) {
	return readVoiceHours(async () =>
		Response.json({
			periodKey: "cal:2026-12",
			usedSeconds: usedHours * HOUR,
			limitSeconds: limitHours * HOUR,
		}),
	);
}

it("warns at 90% of a larger limit, not at 18 hours", async () => {
	expect((await withLimit(18, 30))?.warn).toBe(false);
	expect((await withLimit(26.9, 30))?.warn).toBe(false);
	expect((await withLimit(27, 30))?.warn).toBe(true);
	expect((await withLimit(29.99, 30))?.warn).toBe(true);
	expect((await withLimit(30, 30))?.warn).toBe(false);
});

it("counts the hours really left, rounded down to a half hour", async () => {
	expect((await withLimit(27, 30))?.left).toBe(3);
	expect((await withLimit(27.2, 30))?.left).toBe(2.5);
	expect((await withLimit(29.4, 30))?.left).toBe(0.5);
	expect((await withLimit(29.6, 30))?.left).toBe(0);
	expect((await withLimit(31, 30))?.left).toBe(0);
});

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

it("leaves the Account out when an older Worker does not name it", async () => {
	const hours = await readVoiceHours(async () =>
		Response.json({
			periodKey: "cal:2026-12",
			usedSeconds: 0,
			limitSeconds: 72000,
		}),
	);
	expect(hours?.account).toBeUndefined();
});
