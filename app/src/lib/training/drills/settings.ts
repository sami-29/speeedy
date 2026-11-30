/** What the reader sets for the drills. */
export type TrainingSettings = {
	wpm: number;
	chunkWidth: number;
	ramp: boolean;
};

export const TRAINING_PREFS_KEY = "speeedy.training";

export const DEFAULT_TRAINING_SETTINGS: TrainingSettings = {
	wpm: 0,
	chunkWidth: 0,
	ramp: false,
};

export function loadTrainingSettings(
	_storage: Pick<Storage, "getItem"> | undefined,
): TrainingSettings {
	throw new Error("not implemented");
}

export function saveTrainingSettings(
	_storage: Pick<Storage, "setItem"> | undefined,
	_settings: TrainingSettings,
): void {
	throw new Error("not implemented");
}
