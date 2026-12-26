import { m } from "#lib/paraglide/messages.js";
import { compareChunks } from "./drills.ts";

export const lesson4 = {
	number: 4,
	needsPlus: true,
	name: m.lesson_4_name,
	goal: m.lesson_4_goal,
	content: {
		explanation: m.lesson_4_explanation,
		practice: { kind: "chunk-width" },
		takeaway({ comprehension: score, baseline }: Record<string, number>) {
			switch (compareChunks(score, baseline)) {
				case "higher":
					return m.lesson_4_higher({ score, baseline });
				case "same":
					return m.lesson_4_same({ score });
				case "lower":
					return m.lesson_4_lower({ score, baseline });
				case "unknown":
					return m.lesson_4_unknown();
			}
		},
		sources: ["rayner2016", "primativo2016"],
	},
} as const;
