import type { SourceId } from "#lib/learn/sources.ts";
import { m } from "#lib/paraglide/messages.js";
import { lesson1 } from "./lesson-1.ts";
import { lesson2 } from "./lesson-2.ts";
import type { ReaderPractice } from "./practice.ts";

export type Lesson = {
	number: number;
	name: () => string;
	goal: () => string;
	content?: {
		explanation: () => string;
		practice:
			| { kind: "benchmark"; passages: readonly number[] }
			| ReaderPractice;
		takeaway: () => string;
		sources: readonly SourceId[];
	};
};

// A preview has no page. Replace its row with the full Lesson when its practice is ready.
export const lessons: readonly Lesson[] = [
	lesson1,
	lesson2,
	{ number: 3, name: m.lesson_3_name, goal: m.lesson_3_goal },
	{ number: 4, name: m.lesson_4_name, goal: m.lesson_4_goal },
	{ number: 5, name: m.lesson_5_name, goal: m.lesson_5_goal },
	{ number: 6, name: m.lesson_6_name, goal: m.lesson_6_goal },
	{ number: 7, name: m.lesson_7_name, goal: m.lesson_7_goal },
];
