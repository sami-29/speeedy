/**
 * What the reader sees of each achievement: its name, its rule in one line and the mark its
 * Dial carries. The rules themselves live in `buildAchievements`.
 */
import { m } from "#lib/paraglide/messages.js";
import type { AchievementState } from "#lib/stats/achievements.ts";
import type { Series } from "./view.ts";

/** The playful achievements' glyphs, each drawn for Speeedy (Dial.svelte). */
export type Glyph =
	| "moon"
	| "sunrise"
	| "hourglass"
	| "pages"
	| "scripts"
	| "notches";

export type Mark = { numeral: string } | { glyph: Glyph };

export type Described = AchievementState & {
	name: string;
	rule: string;
	mark: Mark;
	/** How far along, in words, while locked; empty when there is nothing to tell yet. */
	sofarText: string;
};

const count = (n: number) => n.toLocaleString();

const WORD_NAMES: Record<number, () => string> = {
	1000: m.achievement_words_1000,
	10000: m.achievement_words_10000,
	100000: m.achievement_words_100000,
	1000000: m.achievement_words_1000000,
};

const WORD_NUMERALS: Record<number, string> = {
	1000: "1k",
	10000: "10k",
	100000: "100k",
	1000000: "1M",
};

const PLAYFUL: Record<
	string,
	{ name: () => string; rule: () => string; glyph: Glyph }
> = {
	"night-owl": {
		name: m.achievement_night_owl,
		rule: m.achievement_night_owl_rule,
		glyph: "moon",
	},
	"early-bird": {
		name: m.achievement_early_bird,
		rule: m.achievement_early_bird_rule,
		glyph: "sunrise",
	},
	"long-haul": {
		name: m.achievement_long_haul,
		rule: m.achievement_long_haul_rule,
		glyph: "hourglass",
	},
	"second-reading": {
		name: m.achievement_second_reading,
		rule: m.achievement_second_reading_rule,
		glyph: "pages",
	},
	"two-languages": {
		name: m.achievement_two_languages,
		rule: m.achievement_two_languages_rule,
		glyph: "scripts",
	},
	"ten-drills": {
		name: m.achievement_ten_drills,
		rule: m.achievement_ten_drills_rule,
		glyph: "notches",
	},
};

function sofarOf(state: AchievementState): string {
	const { have, goal } = state.sofar;
	if (state.earnedAt !== undefined || have <= 0) return "";
	switch (state.series) {
		case "speed":
			return m.achievement_sofar_speed({ have: count(have) });
		case "streak":
			return have === 1
				? m.achievement_sofar_streak_one()
				: m.achievement_sofar_streak({ have: count(have) });
		default:
			return state.id === "long-haul"
				? m.achievement_sofar_minutes({ have: count(have) })
				: m.achievement_sofar_count({ have: count(have), goal: count(goal) });
	}
}

/** The name, rule and mark of one achievement from `buildAchievements`. */
export function describe(state: AchievementState): Described {
	const goal = state.sofar.goal;
	const sofarText = sofarOf(state);
	switch (state.series) {
		case "words":
			return {
				...state,
				name: WORD_NAMES[goal]?.() ?? count(goal),
				rule: m.achievement_words_rule({ goal: count(goal) }),
				mark: { numeral: WORD_NUMERALS[goal] ?? count(goal) },
				sofarText,
			};
		case "speed":
			return {
				...state,
				name: m.achievement_speed({ goal: String(goal) }),
				rule: m.achievement_speed_rule({ goal: String(goal) }),
				mark: { numeral: String(goal) },
				sofarText,
			};
		case "streak":
			return {
				...state,
				name: m.achievement_streak({ goal: String(goal) }),
				rule: m.achievement_streak_rule({ goal: String(goal) }),
				mark: { numeral: String(goal) },
				sofarText,
			};
		case "finished":
			return {
				...state,
				name:
					goal === 1 ? m.achievement_finished_1() : m.achievement_finished_10(),
				rule:
					goal === 1
						? m.achievement_finished_1_rule()
						: m.achievement_finished_10_rule(),
				mark: { numeral: String(goal) },
				sofarText,
			};
		case "playful": {
			const entry = PLAYFUL[state.id];
			return {
				...state,
				name: entry?.name() ?? state.id,
				rule: entry?.rule() ?? "",
				mark: { glyph: entry?.glyph ?? "notches" },
				sofarText,
			};
		}
	}
}

export const seriesName = (series: Series): string =>
	({
		words: m.series_words,
		speed: m.series_speed,
		streak: m.series_streak,
		finished: m.series_finished,
		playful: m.series_playful,
	})[series]();
