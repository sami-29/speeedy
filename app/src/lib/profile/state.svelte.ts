import { browser } from "$app/env";
import { deviceStorage } from "../device-storage.ts";
import { library } from "../library/instance.ts";
import type { AchievementState } from "../stats/achievements.ts";
import { onSessionSaved } from "../stats/saved.ts";
import {
	achievementsFor,
	deviceTimeZone,
	earnedBySession,
	type History,
	readHistory,
} from "./history.ts";
import {
	loadProfilePrefs,
	nameFrom,
	type ProfilePrefs,
	photoFrom,
	saveProfilePrefs,
} from "./prefs.ts";
import { earned, initialsOf, newIds } from "./view.ts";

/**
 * The reader's profile on this page: the name and photo the header avatar shows, the
 * achievements worked out from the Library, and what is New since the last visit. One
 * instance, read by the header and the profile alike.
 */
class ProfileState {
	prefs = $state<ProfilePrefs>(loadProfilePrefs(undefined));
	achievements = $state.raw<readonly AchievementState[]>([]);
	/** When the first Session began, or undefined before any. */
	since = $state<number | undefined>(undefined);
	/** Set once the achievements have been worked out from the Library. */
	loaded = $state(false);

	initials = $derived(initialsOf(this.prefs.name));
	newIds = $derived(newIds(this.achievements, this.prefs.opened));
	/** The avatar's red dot: something is New, and the reader shows achievements. */
	dot = $derived(
		this.prefs.showAchievements && this.loaded && this.newIds.length > 0,
	);

	private refreshing: Promise<void> | undefined;
	private again = false;
	/** The Library as the last refresh read it. Not state: nothing on screen shows it. */
	private history: History | undefined;

	constructor() {
		if (!browser) return;
		this.prefs = loadProfilePrefs(deviceStorage());
	}

	/** Read the prefs again, as another page (a 1.x carry-over) may have written them. */
	reload() {
		this.prefs = loadProfilePrefs(deviceStorage());
	}

	/** Work the achievements out again from what the Library holds now. */
	refresh(): Promise<void> {
		if (this.refreshing) {
			this.again = true;
			return this.refreshing;
		}
		this.refreshing = (async () => {
			do {
				this.again = false;
				try {
					const history = await readHistory(library());
					this.history = history;
					this.achievements = achievementsFor(history, deviceTimeZone());
					this.since = history.sessions.reduce<number | undefined>(
						(first, each) =>
							first === undefined || each.startedAt < first
								? each.startedAt
								: first,
						undefined,
					);
					this.loaded = true;
				} catch {
					// A Library that will not answer shows no achievements, and no dot.
				}
			} while (this.again);
			this.refreshing = undefined;
		})();
		return this.refreshing;
	}

	/**
	 * What one saved Session earned: the achievements earned with it and not without it. It
	 * reads the history the refresh after that Session's save reads, so a finished Session
	 * reads the Library once. A Library that will not answer earns nothing.
	 */
	async unlocksFor(sessionId: string): Promise<AchievementState[]> {
		const holds = () =>
			this.history?.sessions.some((each) => each.id === sessionId) ?? false;
		await this.refreshing;
		if (!holds()) await this.refresh();
		if (!this.history || !holds()) return [];
		return earnedBySession(this.history, sessionId, deviceTimeZone());
	}

	private change(next: Partial<ProfilePrefs>) {
		this.prefs = { ...this.prefs, ...next };
		saveProfilePrefs(deviceStorage(), this.prefs);
	}

	setName(name: string) {
		this.change({ name: nameFrom(name) });
	}

	setPhoto(photo: string | null) {
		this.change({ photo: photo === null ? null : photoFrom(photo) });
	}

	setShowAchievements(on: boolean) {
		this.change({ showAchievements: on });
	}

	/** The profile was opened: what is earned now is no longer New. */
	markOpened(at = Date.now()) {
		this.change({
			opened: { at, seen: earned(this.achievements).map((each) => each.id) },
		});
	}
}

export const profile = new ProfileState();

let watching = false;

/** Keep the achievements in step with the Library: now, and after every saved Session. */
export function watchAchievements(): () => void {
	if (watching || !browser) return () => {};
	watching = true;
	void profile.refresh();
	const stop = onSessionSaved(() => void profile.refresh());
	return () => {
		stop();
		watching = false;
	};
}
