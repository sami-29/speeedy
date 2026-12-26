import { expect, it } from "vitest";
import { monthlyPeriodKey } from "../src/billing/monthly-period";

it.each([
	["2027-01-30", "2027-01-31"],
	["2027-01-31", "2027-02-28"],
	["2027-02-27", "2027-02-28"],
	["2027-02-28", "2027-03-31"],
	["2027-04-01", "2027-04-30"],
	["2028-02-28", "2028-02-29"],
	["2028-02-29", "2028-03-31"],
])(
	"a 31st billing day resets after %s on %s at the same UTC time",
	(now, reset) => {
		const time = "T23:59:58.123Z";
		const end = Date.parse(`${now.slice(0, 4)}-12-31${time}`);
		expect(monthlyPeriodKey(end, Date.parse(now + time))).toBe(
			`sub:${Date.parse(reset + time)}`,
		);
	},
);
