import { MICRO_SURVEYS, type MicroSurvey } from "@speeedy/contracts";
import { READING_DAY_MS } from "@speeedy/engine";
import { isRecord, readJson } from "#lib/device-storage.ts";

export const SURVEY_STORAGE_KEY = "speeedy.surveys";

/** What the device remembers about the micro-surveys. Nothing of it ever leaves. */
type Memory = {
	/** Shown once, whether or not it was answered. */
	shown: MicroSurvey[];
	/** "Don't ask again". */
	off: boolean;
	/** The Sessions stored when a survey was last on screen: the next one waits for more. */
	shownAtSessions: number;
	/** The reader has listened to the on-device voice. */
	heardVoice: boolean;
};

export type SurveysOptions = {
	storage: Pick<Storage, "getItem" | "setItem"> | undefined;
	/** Every Session the Library holds. */
	sessions: () => Promise<readonly { activeMs: number }[]>;
	/** Whether this reader has Plus, from the plan the Worker reports. */
	plus: () => Promise<boolean>;
	track: (event: MicroSurvey, properties: { answer: string }) => void;
};

export type Surveys = ReturnType<typeof createSurveys>;

function recall(storage: SurveysOptions["storage"]): Memory {
	const saved = readJson(storage, SURVEY_STORAGE_KEY);
	const record = isRecord(saved) ? saved : {};
	const shown = Array.isArray(record.shown) ? record.shown : [];
	return {
		shown: MICRO_SURVEYS.filter((name) => shown.includes(name)),
		off: record.off === true,
		shownAtSessions:
			typeof record.shownAtSessions === "number" ? record.shownAtSessions : 0,
		heardVoice: record.heardVoice === true,
	};
}

/**
 * Decides which micro-survey is on screen: at most one, none twice, and no second one until
 * the reader has finished another Session. They are asked strictly in the order of
 * `MICRO_SURVEYS`: the first one not yet shown is the only one that can come, and while its
 * moment has not come nothing comes. The one exception is the voice rating, which cannot be
 * answered before the reader has heard the on-device voice, so it takes no place in the line
 * until then. The page calls `check` on a quiet screen, never over the text being read.
 */
export function createSurveys({
	storage,
	sessions,
	plus,
	track,
}: SurveysOptions) {
	let open: MicroSurvey | null = null;
	let counted = 0;
	let queue: Promise<void> = Promise.resolve();
	let subscriber: Promise<boolean> | undefined;
	const listeners = new Set<() => void>();

	/** False when the device cannot keep it, as in a blocked store. */
	const remember = (memory: Memory): boolean => {
		try {
			if (!storage) return false;
			storage.setItem(SURVEY_STORAGE_KEY, JSON.stringify(memory));
			return true;
		} catch {
			return false;
		}
	};

	const show = (next: MicroSurvey | null) => {
		if (next === open) return;
		open = next;
		for (const listener of [...listeners]) listener();
	};

	/** Whether a survey holds its place in the line: the voice rating waits for the voice. */
	const inLine = (name: MicroSurvey, memory: Memory): boolean =>
		name !== "survey_voice_rating" || memory.heardVoice;

	async function isDue(
		name: MicroSurvey,
		all: readonly { activeMs: number }[],
		memory: Memory,
	): Promise<boolean> {
		switch (name) {
			case "survey_found":
				// The first activation: a minute of reading in one Session.
				return all.some((session) => session.activeMs >= READING_DAY_MS);
			case "survey_reading":
				return all.length >= 3;
			case "survey_disappointment":
				return all.length >= 5;
			case "survey_voice_rating":
				return memory.heardVoice;
			case "survey_next":
				if (all.length >= 10) return true;
				// A Plus subscriber is asked without waiting for the tenth Session. Nobody has
				// Plus yet: the Worker reports the free plan until accounts and billing exist.
				subscriber ??= plus().catch(() => false);
				return subscriber;
		}
	}

	async function evaluate(): Promise<void> {
		if (recall(storage).off) return;
		const all = await sessions();
		counted = all.length;
		if (open || all.length === 0) return;
		const memory = recall(storage);
		if (all.length <= memory.shownAtSessions) return;
		// The next one in line: the first not yet shown. A later one never goes ahead of it.
		const name = MICRO_SURVEYS.find(
			(survey) => !memory.shown.includes(survey) && inLine(survey, memory),
		);
		if (!name || !(await isDue(name, all, memory))) return;
		// Read again: a refusal may have come while the answer was on its way.
		const latest = recall(storage);
		if (latest.off) return;
		// It counts as shown from now; without a record of that it is not shown at all.
		const kept = remember({
			...latest,
			shown: [...latest.shown, name],
			shownAtSessions: all.length,
		});
		if (kept) show(name);
	}

	/** Takes the survey off the screen. The next one waits for another Session. */
	const close = () => {
		const memory = recall(storage);
		remember({
			...memory,
			shownAtSessions: Math.max(memory.shownAtSessions, counted),
		});
		show(null);
	};

	return {
		/** The survey on screen, if any. */
		current: (): MicroSurvey | null => open,
		/** Told when `current` changes. */
		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		/** Puts a due survey on screen. Never rejects: a Library that will not answer asks nothing. */
		check(): Promise<void> {
			queue = queue.then(evaluate).catch(() => undefined);
			return queue;
		},
		answer(value: string) {
			if (!open) return;
			track(open, { answer: value });
			close();
		},
		dismiss: close,
		/** "Don't ask again": turns every micro-survey off on this device. */
		stop() {
			remember({ ...recall(storage), off: true });
			show(null);
		},
		heardVoice() {
			remember({ ...recall(storage), heardVoice: true });
		},
	};
}
