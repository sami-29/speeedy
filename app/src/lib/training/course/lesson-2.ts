import { m } from "#lib/paraglide/messages.js";
import { COURSE_PASSAGES } from "./passages.ts";

export const lesson2 = {
	number: 2,
	name: m.lesson_2_name,
	goal: m.lesson_2_goal,
	content: {
		explanation: m.lesson_2_explanation,
		practice: {
			kind: "reader",
			passage: COURSE_PASSAGES[0],
			prompt: () => m.lesson_2_prompt({ sentence: m.reader_rewind_sentence() }),
		},
		takeaway: m.lesson_2_takeaway,
		sources: ["schotter2014"],
	},
} as const;
