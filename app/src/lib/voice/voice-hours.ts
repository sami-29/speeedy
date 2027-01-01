export type VoiceHours = {
	used: number;
	limit: number;
	reset: string;
	/** Running low: 90% of the limit is used and some is left. */
	warn: boolean;
	/** Hours left this month, rounded down to a half hour. */
	left: number;
	/** The Account they are for. Left out by a Worker older than this field. */
	account?: string;
};

const HALF_HOUR = 1800;
const WARN_AT = 0.9;

const date = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
});

/** Billing periods end at a Unix timestamp in milliseconds. Calendar months roll over in UTC. */
export async function readVoiceHours(
	fetcher: typeof fetch = fetch,
): Promise<VoiceHours | undefined> {
	try {
		const response = await fetcher("/api/voice/usage");
		if (!response.ok) return;
		const { usedSeconds, limitSeconds, periodKey, account } =
			await response.json();
		if (
			!Number.isFinite(limitSeconds) ||
			limitSeconds <= 0 ||
			!Number.isFinite(usedSeconds) ||
			usedSeconds < 0
		)
			return;
		const month = /^cal:(\d{4})-(0[1-9]|1[0-2])$/.exec(periodKey);
		const end = month
			? Date.UTC(Number(month[1]), Number(month[2]), 1)
			: /^sub:\d+$/.test(periodKey)
				? Number(periodKey.slice(4))
				: NaN;
		if (!Number.isFinite(end)) return;
		return {
			used: usedSeconds / 3600,
			limit: limitSeconds / 3600,
			reset: date.format(end),
			warn: usedSeconds >= limitSeconds * WARN_AT && usedSeconds < limitSeconds,
			left:
				Math.max(0, Math.floor((limitSeconds - usedSeconds) / HALF_HOUR)) / 2,
			...(typeof account === "string" && account ? { account } : {}),
		};
	} catch {
		return undefined;
	}
}
