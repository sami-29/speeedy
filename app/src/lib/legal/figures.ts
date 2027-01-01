import { LAUNCH_DISCOUNT_UNTIL, PLANS } from "@speeedy/contracts";

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/**
 * The launch offer's end, in UTC to the minute, cut down rather than rounded so nobody is
 * promised a moment longer than checkout gives: "16 January 2027, 23:59 UTC".
 */
function launchEnds(until: string): string {
	const end = new Date(until);
	const time = [end.getUTCHours(), end.getUTCMinutes()]
		.map((part) => String(part).padStart(2, "0"))
		.join(":");
	return `${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]} ${end.getUTCFullYear()}, ${time} UTC`;
}

/**
 * The Plus prices and limits the Terms quote, read from the plan data so the page cannot
 * drift from what the Worker sells. Polar is the live provider; the Stripe fallback carries
 * the same prices.
 */
export function plusFigures(): {
	monthly: string;
	annual: string;
	launch: string;
	launchEnds: string;
	hours: string;
	quizzes: string;
	freeQuizzes: string;
	sync: string;
} {
	const { prices, limits } = PLANS.plus;
	const dollars = (cents: number): string => `$${cents / 100}`;
	return {
		monthly: dollars(prices.polar.monthly.usdCents),
		annual: dollars(prices.polar.annual.usdCents),
		launch: dollars(prices.polar.annualLaunch.usdCents),
		launchEnds: launchEnds(LAUNCH_DISCOUNT_UNTIL),
		hours: String(limits.voiceHoursPerMonth),
		quizzes: String(limits.aiActionsPerMonth),
		freeQuizzes: String(PLANS.free.limits.aiActionsPerDay),
		sync: `${limits.syncBytes / 1_000_000_000} GB`,
	};
}
