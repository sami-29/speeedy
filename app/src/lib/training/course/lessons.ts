import type { SourceId } from "#lib/learn/sources.ts";
import { m } from "#lib/paraglide/messages.js";
import type { DrillKind } from "../drills/pacing.ts";
import { lesson1 } from "./lesson-1.ts";
import { lesson2 } from "./lesson-2.ts";
import { lesson3 } from "./lesson-3.ts";
import { lesson4 } from "./lesson-4.ts";
import type { ReaderPractice } from "./practice.ts";

export type Lesson = {
	number: number;
	needsPlus?: boolean;
	name: () => string;
	goal: () => string;
	content?: {
		explanation: () => string;
		practice:
			| { kind: "benchmark"; passages: readonly number[] }
			| ReaderPractice
			| { kind: DrillKind };
		takeaway: (scores: Record<string, number>) => string;
		sources: readonly SourceId[];
	};
};

// A preview has no page. Replace its row with the full Lesson when its practice is ready.
export const lessons: readonly Lesson[] = [
	lesson1,
	lesson2,
	lesson3,
	lesson4,
	{ number: 5, needsPlus: true, name: m.lesson_5_name, goal: m.lesson_5_goal },
	{ number: 6, needsPlus: true, name: m.lesson_6_name, goal: m.lesson_6_goal },
	{ number: 7, needsPlus: true, name: m.lesson_7_name, goal: m.lesson_7_goal },
];
