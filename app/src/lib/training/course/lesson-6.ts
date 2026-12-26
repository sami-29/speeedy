import { m } from "#lib/paraglide/messages.js";
import { COURSE_PASSAGES } from "./passages.ts";

export const lesson6 = {
	number: 6,
	needsPlus: true,
	name: m.lesson_6_name,
	goal: m.lesson_6_goal,
	content: {
		explanation: m.lesson_6_explanation,
		practice: {
			kind: "reader",
			// Lesson 2 reads the first passage.
			passage: COURSE_PASSAGES[1],
			prompt: m.lesson_6_listen_prompt,
			voice: {
				listenNote: m.lesson_6_listen_note,
				pacerNote: m.lesson_6_pacer_note,
				pacerPrompt: m.lesson_6_pacer_prompt,
			},
		},
		takeaway: m.lesson_6_takeaway,
		sources: ["rayner2016"],
	},
} as const;
