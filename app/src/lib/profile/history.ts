import type { LibraryStore } from "#lib/library/store.ts";
import {
	type AchievementHistory,
	type AchievementState,
	buildAchievements,
} from "#lib/stats/achievements.ts";
import { newlyEarned } from "./view.ts";

export type History = Omit<AchievementHistory, "timeZone">;

/** The device's time zone, or UTC where the browser cannot say. */
export function deviceTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	} catch {
		return "UTC";
	}
}

/**
 * The 20 achievements. A time zone this browser does not know would throw: the clock rules
 * are then read in UTC, so the profile still shows.
 */
export function achievementsFor(
	history: History,
	timeZone: string,
): AchievementState[] {
	try {
		return buildAchievements({ ...history, timeZone });
	} catch (error) {
		if (!(error instanceof RangeError)) throw error;
		return buildAchievements({ ...history, timeZone: "UTC" });
	}
}

/** What one Session earned: the achievements earned with it and not without it. */
export function earnedBySession(
	history: History,
	sessionId: string,
	timeZone: string,
): AchievementState[] {
	const without = {
		...history,
		sessions: history.sessions.filter((each) => each.id !== sessionId),
	};
	return newlyEarned(
		achievementsFor(without, timeZone),
		achievementsFor(history, timeZone),
	);
}

export type HistoryStore = Pick<
	LibraryStore,
	"sessions" | "trainingResults" | "list" | "dailyGoalChanges"
>;

/** Everything the achievements are worked out from, as the Library holds it now. */
export async function readHistory(store: HistoryStore): Promise<History> {
	const [sessions, trainingResults, documents, goalChanges] = await Promise.all(
		[
			store.sessions(),
			store.trainingResults(),
			store.list(),
			store.dailyGoalChanges(),
		],
	);
	return { sessions, trainingResults, documents, goalChanges };
}
