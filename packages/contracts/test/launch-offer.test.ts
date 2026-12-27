// Seam: the launch offer's end moment, shared by the Worker's checkout and the pages that
// show the price. Run with: pnpm --filter @speeedy/contracts test:unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";
import { LAUNCH_DISCOUNT_UNTIL, launchOfferOpen } from "../src/plans.ts";

const END = Date.parse(LAUNCH_DISCOUNT_UNTIL);

describe("the launch offer's end moment", () => {
	it("is one exact moment, in UTC", () => {
		assert.equal(LAUNCH_DISCOUNT_UNTIL, "2027-01-16T23:59:59Z");
		assert.ok(Number.isFinite(END));
	});

	it("is the moment the Worker is deployed with", () => {
		const config = readFileSync(
			new URL("../../../worker/wrangler.jsonc", import.meta.url),
			"utf8",
		);
		const values = [
			...config.matchAll(/"LAUNCH_DISCOUNT_UNTIL":\s*"([^"]*)"/g),
		].map((match) => match[1]);
		assert.deepEqual(values, [LAUNCH_DISCOUNT_UNTIL]);
	});
});

describe("launchOfferOpen", () => {
	it("is open one second before the end", () => {
		assert.equal(launchOfferOpen(END - 1000), true);
	});

	it("is closed at the end itself, as checkout is", () => {
		assert.equal(launchOfferOpen(END), false);
	});

	it("is closed one second after the end", () => {
		assert.equal(launchOfferOpen(END + 1000), false);
	});

	it("reads another end moment when one is given, as the Worker's env can", () => {
		const other = "2030-06-01T00:00:00Z";
		const otherEnd = Date.parse(other);
		assert.equal(launchOfferOpen(otherEnd - 1000, other), true);
		assert.equal(launchOfferOpen(otherEnd, other), false);
	});

	it("is closed when no end moment is set, or it cannot be read", () => {
		assert.equal(launchOfferOpen(0, ""), false);
		assert.equal(launchOfferOpen(0, "soon"), false);
	});
});
