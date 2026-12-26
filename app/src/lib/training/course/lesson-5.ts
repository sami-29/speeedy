import { formatNumber } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";
import { COURSE_PASSAGES } from "./passages.ts";

export const lesson5 = {
	number: 5,
	needsPlus: true,
	name: m.lesson_5_name,
	goal: m.lesson_5_goal,
	content: {
		explanation: m.lesson_5_explanation,
		practice: {
			kind: "reader",
			passage: COURSE_PASSAGES[0],
			prompt: m.lesson_5_skim_prompt,
			own: {
				second: m.lesson_5_read_prompt,
				ownNote: m.lesson_5_own,
				builtInNote: m.lesson_5_built_in,
			},
		},
		takeaway({ skimWpm, readWpm }: Record<string, number>) {
			return skimWpm === undefined || readWpm === undefined
				? m.lesson_5_takeaway()
				: m.lesson_5_takeaway_speeds({
						skim: formatNumber(skimWpm),
						read: formatNumber(readWpm),
					});
		},
		sources: ["rayner2016"],
	},
} as const;
