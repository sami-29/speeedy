import { describe, expect, it } from "vitest";
import {
	DEFAULT_PREFS,
	type ListenPrefs,
} from "../src/lib/reader/listen/prefs.ts";
import {
	listenChanges,
	withSyncedListen,
} from "../src/lib/reader/listen/synced-listen.ts";

// Ticket 49 lists the Server Voice and the voice speed among the reading preferences that
// sync (issue 56). The Device or browser voice the reader chose stays on this device.

const HEART = "speeedy:server/af_heart";
const EMMA = "speeedy:server/bf_emma";

const prefs = (over: Partial<ListenPrefs> = {}): ListenPrefs => ({
	...DEFAULT_PREFS,
	...over,
});

describe("what Listen sends", () => {
	it("is the voice speed and a Server Voice, by id", () => {
		expect(
			listenChanges(prefs(), prefs({ rate: 1.3, voices: { en: HEART } })),
		).toEqual([
			["voiceRate", 1.3],
			["serverVoice", "af_heart"],
		]);
	});

	it("is never a Device or browser voice", () => {
		expect(
			listenChanges(
				prefs({ voices: { en: HEART } }),
				prefs({ voices: { en: "Google UK English Female", fr: "Thomas" } }),
			),
		).toEqual([]);
		expect(listenChanges(prefs(), prefs({ voices: { fr: "Thomas" } }))).toEqual(
			[],
		);
	});

	it("is nothing when nothing synced changed", () => {
		expect(listenChanges(prefs({ rate: 1.2 }), prefs({ rate: 1.2 }))).toEqual(
			[],
		);
	});
});

describe("what Listen takes from another device", () => {
	it("takes the voice speed, held to its range", () => {
		expect(
			withSyncedListen(prefs(), {
				voiceRate: { value: 1.4, changedAt: 5 },
			}).rate,
		).toBe(1.4);
		expect(
			withSyncedListen(prefs(), {
				voiceRate: { value: 40, changedAt: 5 },
			}).rate,
		).toBe(2.5);
	});

	it("takes a Server Voice chosen there after this device last chose an English voice", () => {
		const here = prefs({
			voices: { en: "Samantha", fr: "Thomas" },
			englishChosenAt: 100,
		});
		const later = withSyncedListen(here, {
			serverVoice: { value: "bf_emma", changedAt: 200 },
		});
		expect(later.voices).toEqual({ en: EMMA, fr: "Thomas" });
		expect(later.englishChosenAt).toBe(200);
		// Once taken, the same entry changes nothing more.
		expect(
			withSyncedListen(later, {
				serverVoice: { value: "bf_emma", changedAt: 200 },
			}),
		).toEqual(later);
	});

	it("keeps a voice this device chose later, Device Voice or not", () => {
		const here = prefs({ voices: { en: "Samantha" }, englishChosenAt: 300 });
		expect(
			withSyncedListen(here, {
				serverVoice: { value: "bf_emma", changedAt: 200 },
			}).voices,
		).toEqual({ en: "Samantha" });
	});

	it("ignores a value that is not a Server Voice", () => {
		const here = prefs({ voices: { en: "Samantha" } });
		expect(
			withSyncedListen(here, {
				serverVoice: { value: "Samantha", changedAt: 500 },
				voiceRate: { value: "fast", changedAt: 500 },
			}),
		).toEqual(here);
	});
});
