import { readFileSync } from "node:fs";
import { MICRO_SURVEYS, SURVEY_DEFINITIONS } from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { onSessionSaved, sessionSaved } from "../src/lib/stats/saved.ts";
import {
	createSurveys,
	SURVEY_STORAGE_KEY,
} from "../src/lib/surveys/controller.ts";

const MINUTE = 60_000;

function memoryStorage(initial?: string) {
	const items = new Map<string, string>();
	if (initial !== undefined) items.set(SURVEY_STORAGE_KEY, initial);
	return {
		items,
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
	};
}

/** `count` Sessions; the first `activated` of them reached a minute of reading. */
const sessions = (count: number, activated = count) =>
	Array.from({ length: count }, (_, i) => ({
		activeMs: i < activated ? MINUTE : 5_000,
	}));

function harness({
	storage = memoryStorage(),
	plus = false,
}: {
	storage?: ReturnType<typeof memoryStorage>;
	plus?: boolean;
} = {}) {
	const world = { sessions: sessions(0), plus, planAsked: 0 };
	const sent: { event: string; properties: unknown }[] = [];
	const make = () =>
		createSurveys({
			storage,
			sessions: async () => world.sessions,
			plus: async () => {
				world.planAsked += 1;
				return world.plus;
			},
			track: (event, properties) => void sent.push({ event, properties }),
		});
	const surveys = make();
	/** Read up to `count` Sessions and reach the next quiet screen. */
	const reach = async (count: number, activated = count) => {
		world.sessions = sessions(count, activated);
		await surveys.check();
		return surveys.current();
	};
	return { surveys, world, sent, storage, make, reach };
}

describe("when a micro-survey is due", () => {
	it("asks nothing before there is a Session", async () => {
		const { reach } = harness();
		expect(await reach(0)).toBeNull();
	});

	it("asks how the reader found Speeedy after the first activation", async () => {
		const { reach } = harness();
		expect(await reach(1, 0)).toBeNull();
		expect(await reach(2, 1)).toBe("survey_found");
	});

	/** Reaches a quiet screen after each Session from `from` to `to`, dismissing what is asked. */
	async function asked(
		{ surveys, reach }: ReturnType<typeof harness>,
		from: number,
		to: number,
		before: (count: number) => void = () => undefined,
	) {
		const seen: unknown[] = [];
		for (let count = from; count <= to; count++) {
			before(count);
			const due = await reach(count);
			if (due) {
				seen.push([count, due]);
				surveys.dismiss();
			}
		}
		return seen;
	}

	it("asks each after its own moment, once", async () => {
		const world = harness();
		const seen = await asked(world, 1, 14, (count) => {
			// The reader first listens to the on-device voice in the sixth Session.
			if (count === 6) world.surveys.heardVoice();
		});
		expect(seen).toEqual([
			[1, "survey_found"],
			[3, "survey_reading"],
			[5, "survey_disappointment"],
			[6, "survey_voice_rating"],
			[10, "survey_next"],
		]);
	});

	it("asks them in their order when several are due at once, one per Session", async () => {
		const world = harness();
		world.surveys.heardVoice();
		expect(await asked(world, 12, 20)).toEqual([
			[12, "survey_found"],
			[13, "survey_reading"],
			[14, "survey_disappointment"],
			[15, "survey_voice_rating"],
			[16, "survey_next"],
		]);
	});

	it("never shows two at once, and no second one before another Session", async () => {
		const { surveys, reach } = harness();
		expect(await reach(12)).toBe("survey_found");
		expect(await reach(13)).toBe("survey_found");
		surveys.dismiss();
		await surveys.check();
		expect(surveys.current()).toBeNull();
		expect(await reach(14)).toBe("survey_reading");
	});

	it("never asks a later one before an earlier one that has not been shown", async () => {
		const { surveys, reach } = harness();
		// Three Sessions and none a minute long: "what are you reading" is due by its count,
		// but "how did you find us" has not had its moment, so nothing is asked yet.
		expect(await reach(3, 0)).toBeNull();
		expect(await reach(4, 0)).toBeNull();
		// The first minute of reading: the first survey comes, then each in its turn.
		expect(await reach(5, 1)).toBe("survey_found");
		surveys.dismiss();
		expect(await reach(6, 1)).toBe("survey_reading");
		surveys.dismiss();
		expect(await reach(7, 1)).toBe("survey_disappointment");
	});

	it("asks about the on-device voice only once the reader has heard it", async () => {
		const storage = memoryStorage(
			JSON.stringify({
				shown: MICRO_SURVEYS.slice(0, 3),
				off: false,
				shownAtSessions: 5,
				heardVoice: false,
			}),
		);
		const { surveys, reach } = harness({ storage });
		expect(await reach(6)).toBeNull();
		surveys.heardVoice();
		expect(await reach(7)).toBe("survey_voice_rating");
	});

	it("does not hold the last one back for a voice the reader never heard", async () => {
		const storage = memoryStorage(
			JSON.stringify({
				shown: MICRO_SURVEYS.slice(0, 3),
				off: false,
				shownAtSessions: 5,
				heardVoice: false,
			}),
		);
		const { reach } = harness({ storage });
		expect(await reach(9)).toBeNull();
		expect(await reach(10)).toBe("survey_next");
	});

	it("asks what to add next after the 10th Session, not before", async () => {
		const storage = memoryStorage(
			JSON.stringify({
				shown: MICRO_SURVEYS.slice(0, 4),
				off: false,
				shownAtSessions: 6,
				heardVoice: true,
			}),
		);
		const { reach } = harness({ storage });
		expect(await reach(9)).toBeNull();
		expect(await reach(10)).toBe("survey_next");
	});

	it("asks a Plus subscriber what to add next before the 10th Session, once", async () => {
		// The three before it have been asked; the voice rating is not due.
		const storage = memoryStorage(
			JSON.stringify({
				shown: MICRO_SURVEYS.slice(0, 3),
				off: false,
				shownAtSessions: 5,
				heardVoice: false,
			}),
		);
		const { surveys, world, reach } = harness({ plus: true, storage });
		expect(await reach(6)).toBe("survey_next");
		surveys.dismiss();
		await reach(12);
		expect(surveys.current()).not.toBe("survey_next");
		expect(world.planAsked).toBe(1);
	});

	it("asks for the plan only when it could change the answer", async () => {
		const { world, reach } = harness();
		await reach(1);
		expect(world.planAsked).toBe(0);
	});
});

describe("answering and refusing", () => {
	it("sends the answer as the survey's registry event and closes it", async () => {
		const { surveys, sent, reach } = harness();
		await reach(1);
		surveys.answer("reddit");
		expect(sent).toEqual([
			{ event: "survey_found", properties: { answer: "reddit" } },
		]);
		expect(surveys.current()).toBeNull();
	});

	it("sends nothing for a dismissal", async () => {
		const { surveys, sent, reach } = harness();
		await reach(1);
		surveys.dismiss();
		expect(sent).toEqual([]);
	});

	it("never asks a shown one again, even unanswered and after a reload", async () => {
		const { make, world, reach } = harness();
		await reach(1);
		const reloaded = make();
		world.sessions = sessions(1);
		await reloaded.check();
		expect(reloaded.current()).toBeNull();
	});

	it("stops all of them with don't ask again, for good", async () => {
		const { surveys, sent, make, world, reach } = harness();
		await reach(1);
		surveys.stop();
		expect(surveys.current()).toBeNull();
		surveys.heardVoice();
		expect(await reach(20)).toBeNull();
		const reloaded = make();
		world.plus = true;
		await reloaded.check();
		expect(reloaded.current()).toBeNull();
		expect(sent).toEqual([]);
	});

	it("shows nothing when the device cannot remember that it did", async () => {
		const storage = memoryStorage();
		storage.setItem = () => {
			throw new Error("blocked");
		};
		const { reach } = harness({ storage });
		expect(await reach(5)).toBeNull();
	});

	it("starts clean from a damaged record", async () => {
		const { reach } = harness({ storage: memoryStorage("{oops") });
		expect(await reach(1)).toBe("survey_found");
	});

	it("tells its listeners when what is asked changes", async () => {
		const { surveys, reach } = harness();
		const seen: unknown[] = [];
		const stop = surveys.subscribe(() => seen.push(surveys.current()));
		await reach(1);
		surveys.dismiss();
		stop();
		await reach(3);
		expect(seen).toEqual(["survey_found", null]);
	});

	it("keeps quiet when the Library will not answer", async () => {
		const surveys = createSurveys({
			storage: memoryStorage(),
			sessions: async () => {
				throw new Error("no storage");
			},
			plus: async () => false,
			track: () => undefined,
		});
		await expect(surveys.check()).resolves.toBeUndefined();
		expect(surveys.current()).toBeNull();
	});
});

describe("the moment a Session is over", () => {
	it("is announced to whoever listens, until they stop", () => {
		let heard = 0;
		const stop = onSessionSaved(() => {
			heard += 1;
		});
		sessionSaved();
		stop();
		sessionSaved();
		expect(heard).toBe(1);
	});
});

describe("the wording", () => {
	const messages = JSON.parse(
		readFileSync(new URL("../messages/en.json", import.meta.url), "utf8"),
	) as Record<string, string>;

	it("matches what PostHog's surveys are set up with, question and choices", () => {
		for (const [name, definition] of Object.entries(SURVEY_DEFINITIONS)) {
			for (const { prop, question, choices } of definition.questions) {
				const base = name === "feedback_sent" ? `feedback_${prop}` : name;
				expect(messages[`${base}_question`], base).toBe(question);
				for (const [value, label] of Object.entries(choices ?? {})) {
					expect(messages[`${base}_${value}`], `${base}.${value}`).toBe(label);
				}
			}
		}
	});
});
