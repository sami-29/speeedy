/**
 * What the profile shows of the 20 achievements: Next up, the shelf of earned ones, Still
 * ahead, and what is New. All of it is worked out from `buildAchievements`; nothing here
 * is stored but the last visit (prefs.ts).
 */
import type { AchievementState } from "#lib/stats/achievements.ts";

export type Series = AchievementState["series"];

/** The shelf's order of series. */
export const SERIES: readonly Series[] = [
	"words",
	"speed",
	"streak",
	"finished",
	"playful",
];

/**
 * When the profile was last opened, and the achievements that were earned then. Null for a
 * reader who never opened it.
 */
export type Opened = { at: number; seen: readonly string[] } | null;

const isEarned = (each: AchievementState) => each.earnedAt !== undefined;

/** Earned ones only, in the shelf's order. */
export const earned = (list: readonly AchievementState[]): AchievementState[] =>
	list.filter(isEarned);

/**
 * The locked achievements nearest to unlocking: the best one of each series, nearest
 * first. Three for a reader who has earned nothing yet, so the first day has something to
 * aim for; two after that.
 */
export function nextUp(list: readonly AchievementState[]): AchievementState[] {
	const count = list.some(isEarned) ? 2 : 3;
	const best = SERIES.flatMap((series) => {
		const locked = list.filter(
			(each) => each.series === series && !isEarned(each),
		);
		// The first of a series wins a tie: it is the nearer goal.
		const top = locked.reduce<AchievementState | undefined>(
			(found, each) =>
				found === undefined || each.progress > found.progress ? each : found,
			undefined,
		);
		return top ? [top] : [];
	});
	// A stable sort keeps the shelf's order between equals.
	return best.sort((a, b) => b.progress - a.progress).slice(0, count);
}

/** Every other locked achievement, by series. A series with none left is left out. */
export function stillAhead(
	list: readonly AchievementState[],
	next: readonly AchievementState[],
): { series: Series; items: AchievementState[] }[] {
	const shown = new Set(next.map((each) => each.id));
	return SERIES.map((series) => ({
		series,
		items: list.filter(
			(each) =>
				each.series === series && !isEarned(each) && !shown.has(each.id),
		),
	})).filter((group) => group.items.length > 0);
}

/**
 * The achievements earned since the profile was last opened. An earned one counts as seen
 * only when it was already earned at that visit: the record that earns one is dated when
 * its Session began, which can be before a visit made while that Session ran.
 */
export function newIds(
	list: readonly AchievementState[],
	opened: Opened,
): string[] {
	const seen = new Set(opened?.seen ?? []);
	return earned(list)
		.map((each) => each.id)
		.filter((id) => !seen.has(id));
}

/** What `after` has earned that `before` had not. */
export function newlyEarned(
	before: readonly AchievementState[],
	after: readonly AchievementState[],
): AchievementState[] {
	const had = new Set(earned(before).map((each) => each.id));
	return earned(after).filter((each) => !had.has(each.id));
}

/** The first letter of each of the first two words, never an emoji or a mark. */
export function initialsOf(name: string): string {
	return name
		.trim()
		.split(/\s+/)
		.map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? "")
		.filter(Boolean)
		.slice(0, 2)
		.join("")
		.toLocaleUpperCase();
}
