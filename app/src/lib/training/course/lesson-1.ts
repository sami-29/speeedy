import { m } from "#lib/paraglide/messages.js";
import { LESSON_1_PASSAGES } from "./progress.ts";

export const lesson1 = {
	number: 1,
	name: m.lesson_1_name,
	goal: m.lesson_1_goal,
	content: {
		explanation: m.lesson_1_explanation,
		practice: { kind: "benchmark", passages: LESSON_1_PASSAGES },
		takeaway: m.lesson_1_takeaway,
		sources: ["rayner2016", "brysbaert2019"],
	},
} as const;
