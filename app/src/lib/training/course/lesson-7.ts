import { m } from "#lib/paraglide/messages.js";
import { LESSON_7_PASSAGES } from "./progress.ts";

export const lesson7 = {
	number: 7,
	needsPlus: true,
	name: m.lesson_7_name,
	goal: m.lesson_7_goal,
	content: {
		explanation: m.lesson_7_explanation,
		practice: { kind: "benchmark", passages: LESSON_7_PASSAGES, rotate: true },
		takeaway: m.lesson_7_takeaway,
		sources: ["rayner2016", "brysbaert2019"],
	},
} as const;
