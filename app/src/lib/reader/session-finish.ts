import { type Described, describe } from "#lib/profile/catalog.ts";
import type { AchievementState } from "#lib/stats/achievements.ts";
import type { EndedSession } from "#lib/stats/record.ts";

/** What the Session-end panel shows: the Session, and what it earned. */
export type Finish = {
	record: EndedSession["record"];
	unlocks: Described[];
};

/** Where the panel learns what a saved Session earned: the reader's profile. */
export type UnlockSource = {
	showAchievements(): boolean;
	unlocksFor(sessionId: string): Promise<readonly AchievementState[]>;
};

export type SessionFinish = {
	/** A Session ended. Hand it to the reading's `onSessionEnd`. */
	ended(session: EndedSession): void;
	/** The reader closed the panel, or reading started again. */
	close(): void;
};

/**
 * The Session-end panel's state. It opens when a Session reaches the last word, at once and
 * with nothing earned, then adds what the saved Session earned, unless the reader has closed
 * it in the meantime. A Session that ends anywhere else opens nothing: the avatar's dot says
 * what it earned.
 */
export function createSessionFinish(
	source: UnlockSource,
	onchange: (finish: Finish | undefined) => void,
): SessionFinish {
	let shown: Finish | undefined;
	const show = (next: Finish | undefined) => {
		shown = next;
		onchange(next);
	};
	return {
		ended({ record, saved }) {
			if (!record.finished) return;
			const panel: Finish = { record, unlocks: [] };
			show(panel);
			if (!source.showAchievements()) return;
			void saved
				.then(async (stored) => {
					if (!stored) return;
					const unlocks = await source.unlocksFor(stored.id);
					if (shown === panel && unlocks.length > 0) {
						show({ record, unlocks: unlocks.map(describe) });
					}
				})
				.catch(() => undefined);
		},
		close() {
			if (shown) show(undefined);
		},
	};
}
