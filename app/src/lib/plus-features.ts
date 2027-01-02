import { showQuiz } from "#lib/ai/features.svelte.ts";
import type { plusFigures } from "#lib/legal/figures.ts";
import { m } from "#lib/paraglide/messages.js";

/** What Plus adds: `text` is the full story on /plus, `short` the home page's one line. */
export function plusFeatures(figures: ReturnType<typeof plusFigures>) {
	return [
		{
			id: "sync",
			figure: figures.sync,
			title: m.plus_sync_title(),
			text: m.plus_sync_text({ sync: figures.sync }),
			short: m.plus_sync_short({ sync: figures.sync }),
		},
		{
			id: "voices",
			figure: m.plus_voices_figure({ hours: figures.hours }),
			title: m.plus_voices_title(),
			text: m.plus_voices_text({ hours: figures.hours }),
			short: m.plus_voices_short({ hours: figures.hours }),
		},
		{
			id: "quiz",
			figure: figures.quizzes,
			title: m.quiz_beta(),
			text: m.plus_quiz_text({
				quizzes: figures.quizzes,
				freeQuizzes: figures.freeQuizzes,
			}),
			short: m.plus_quiz_short({
				quizzes: figures.quizzes,
				freeQuizzes: figures.freeQuizzes,
			}),
		},
		{
			id: "themes",
			figure: m.plus_themes_figure(),
			title: m.plus_themes_title(),
			text: m.plus_themes_text(),
			short: m.plus_themes_short(),
		},
		{
			id: "course",
			figure: m.plus_course_figure(),
			title: m.plus_course_title(),
			text: m.plus_course_text(),
			short: m.plus_course_short(),
		},
	].filter((row) => row.id !== "quiz" || showQuiz());
}

export function freeFeatures(figures: ReturnType<typeof plusFigures>) {
	return [
		m.plus_free_modes(),
		m.plus_free_listen(),
		m.plus_free_files(),
		m.plus_free_display(),
		m.plus_free_pacing(),
		m.plus_free_themes(),
		m.plus_free_check(),
		...(showQuiz()
			? [m.plus_free_quiz({ freeQuizzes: figures.freeQuizzes })]
			: []),
		m.plus_free_library(),
		m.plus_free_stats(),
		m.plus_free_course(),
		m.plus_free_ads(),
	];
}
