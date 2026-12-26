import { formatNumber } from "@speeedy/engine";
import { m } from "#lib/paraglide/messages.js";

export const lesson3 = {
	number: 3,
	needsPlus: true,
	name: m.lesson_3_name,
	goal: m.lesson_3_goal,
	content: {
		explanation: m.lesson_3_explanation,
		practice: { kind: "sprints" },
		takeaway({ heldWpm, missedWpm }: Record<string, number>) {
			if (missedWpm === undefined)
				return m.lesson_3_none({ held: formatNumber(heldWpm) });
			const missed = formatNumber(missedWpm);
			return heldWpm === undefined
				? m.lesson_3_first({ missed })
				: m.lesson_3_limit({ held: formatNumber(heldWpm), missed });
		},
		sources: ["rayner2016"],
	},
} as const;
