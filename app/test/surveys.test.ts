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
	const after = async (count: number, activated = count) => {
		world.sessions = sessions(count, activated);
		await surveys.check();
		return surveys.current();
	};
	return { surveys, world, sent, storage, make, after };
}

describe("when a micro-survey is due", () => {
	it("asks nothing before there is a Session", async () => {
		const { after } = harness();
		expect(await after(0)).toBeNull();
	});

	it("asks how the reader found Speeedy after the first activation", async () => {
		const { after } = harness();
		expect(await after(1, 0)).toBeNull();
		expect(await after(2, 1)).toBe("survey_found");
	});

	it("asks the five in order, one per Session, each once", async () => {
		const { surveys, after } = harness();
		const asked: unknown[] = [];
		surveys.heardVoice();
		for (let count = 1; count <= 14; count++) {
			const due = await after(count);
			if (due) {
				asked.push([count, due]);
				surveys.dismiss();
			}
		}
		expect(asked).toEqual([
			[1, "survey_found"],
			[3, "survey_reading"],
			[5, "survey_disappointment"],
			[6, "survey_voice_rating"],
			[10, "survey_next"],
		]);
	});

	it("never shows two at once, and no second one before another Session", async () => {
		const { surveys, after } = harness();
		expect(await after(12)).toBe("survey_found");
		expect(await after(13)).toBe("survey_found");
		surveys.dismiss();
		await surveys.check();
		expect(surveys.current()).toBeNull();
		expect(await after(14)).toBe("survey_reading");
	});

	it("does not hold the later ones back for one that is not due", async () => {
		const { after } = harness();
		// No activation and no on-device voice: the others still come.
		expect(await after(3, 0)).toBe("survey_reading");
	});

	it("asks about the on-device voice only once the reader has heard it", async () => {
		const { surveys, after } = harness();
		expect(await after(1)).toBe("survey_found");
		surveys.dismiss();
		expect(await after(2)).toBeNull();
		surveys.heardVoice();
		expect(await after(2)).toBe("survey_voice_rating");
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
		const { after } = harness({ storage });
		expect(await after(9)).toBeNull();
		expect(await after(10)).toBe("survey_next");
	});

	it("asks a Plus subscriber what to add next before the 10th Session, once", async () => {
		const { surveys, world, after } = harness({ plus: true });
		expect(await after(1, 0)).toBe("survey_next");
		surveys.dismiss();
		await after(12);
		expect(surveys.current()).not.toBe("survey_next");
		expect(world.planAsked).toBe(1);
	});

	it("asks for the plan only when it could change the answer", async () => {
		const { world, after } = harness();
		await after(1);
		expect(world.planAsked).toBe(0);
	});
});

describe("answering and refusing", () => {
	it("sends the answer as the survey's registry event and closes it", async () => {
		const { surveys, sent, after } = harness();
		await after(1);
		surveys.answer("reddit");
		expect(sent).toEqual([
			{ event: "survey_found", properties: { answer: "reddit" } },
		]);
		expect(surveys.current()).toBeNull();
	});

	it("sends nothing for a dismissal", async () => {
		const { surveys, sent, after } = harness();
		await after(1);
		surveys.dismiss();
		expect(sent).toEqual([]);
	});

	it("never asks a shown one again, even unanswered and after a reload", async () => {
		const { make, world, after } = harness();
		await after(1);
		const reloaded = make();
		world.sessions = sessions(1);
		await reloaded.check();
		expect(reloaded.current()).toBeNull();
	});

	it("stops all of them with don't ask again, for good", async () => {
		const { surveys, sent, make, world, after } = harness();
		await after(1);
		surveys.stop();
		expect(surveys.current()).toBeNull();
		surveys.heardVoice();
		expect(await after(20)).toBeNull();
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
		const { after } = harness({ storage });
		expect(await after(5)).toBeNull();
	});

	it("starts clean from a damaged record", async () => {
		const { after } = harness({ storage: memoryStorage("{oops") });
		expect(await after(1)).toBe("survey_found");
	});

	it("tells its listeners when what is asked changes", async () => {
		const { surveys, after } = harness();
		const seen: unknown[] = [];
		const stop = surveys.subscribe(() => seen.push(surveys.current()));
		await after(1);
		surveys.dismiss();
		stop();
		await after(3);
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
