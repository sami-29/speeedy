import type { SourceId } from "#lib/learn/sources.ts";
import type { DrillKind } from "../drills/pacing.ts";
import { lesson1 } from "./lesson-1.ts";
import { lesson2 } from "./lesson-2.ts";
import { lesson3 } from "./lesson-3.ts";
import { lesson4 } from "./lesson-4.ts";
import { lesson5 } from "./lesson-5.ts";
import { lesson6 } from "./lesson-6.ts";
import { lesson7 } from "./lesson-7.ts";
import type { ReaderPractice } from "./practice.ts";

export type Lesson = {
	number: number;
	needsPlus?: boolean;
	name: () => string;
	goal: () => string;
	content?: {
		explanation: () => string;
		practice:
			| { kind: "benchmark"; passages: readonly number[]; rotate?: true }
			| ReaderPractice
			| { kind: DrillKind };
		takeaway: (scores: Record<string, number>) => string;
		sources: readonly SourceId[];
	};
};

export const lessons: readonly Lesson[] = [
	lesson1,
	lesson2,
	lesson3,
	lesson4,
	lesson5,
	lesson6,
	lesson7,
];
