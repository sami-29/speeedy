export const SURVEY_STORAGE_KEY = "speeedy.surveys";

export type SurveysOptions = {
	storage: Pick<Storage, "getItem" | "setItem"> | undefined;
	sessions: () => Promise<readonly { activeMs: number }[]>;
	plus: () => Promise<boolean>;
	track: (event: string, properties: { answer: string }) => void;
};

export function createSurveys(_options: SurveysOptions) {
	return {
		current: (): string | null => null,
		subscribe:
			(_listener: () => void): (() => void) =>
			() => {},
		check: async (): Promise<void> => {},
		answer(_value: string) {},
		dismiss() {},
		stop() {},
		heardVoice() {},
	};
}
