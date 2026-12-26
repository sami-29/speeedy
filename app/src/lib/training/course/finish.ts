import { library } from "#lib/library/instance.ts";
import { trackEvent } from "#lib/telemetry.ts";

export async function finishLesson(
	lesson: number,
	scores: Record<string, number> = {},
) {
	await library().addTrainingResult({
		kind: "lesson",
		scores: { lesson, ...scores },
	});
	trackEvent("lesson_finished", { lesson });
}
