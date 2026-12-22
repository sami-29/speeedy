import type { ModeId } from "../reader/modes.ts";
import { clampWpm } from "../reader/wpm.ts";

/** Length past which a generated Share Link gets a quiet length warning. */
export const SHARE_LINK_WARN_LENGTH = 2000;

export type ShareHintOptions = {
	wpm?: number;
	mode?: ModeId;
	steady?: boolean;
};

/** The `?wpm=…&mode=…&steady=1` query for the options chosen in the creator. */
export function shareQuery(options: ShareHintOptions): string {
	const params = new URLSearchParams();
	if (options.wpm !== undefined) {
		params.set("wpm", String(clampWpm(options.wpm)));
	}
	if (options.mode !== undefined) params.set("mode", options.mode);
	if (options.steady) params.set("steady", "1");
	const query = params.toString();
	return query ? `?${query}` : "";
}

/** The full Share Link URL for a created payload, with any chosen query hints. */
export function shareLinkUrl(
	origin: string,
	payload: string,
	options: ShareHintOptions = {},
): string {
	return `${origin.replace(/\/$/, "")}/s${shareQuery(options)}#${payload}`;
}

/** Whether a generated link is long enough to show the gentle length warning. */
export const shareLinkIsLong = (link: string): boolean =>
	link.length > SHARE_LINK_WARN_LENGTH;
