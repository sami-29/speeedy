import type { FirstSyncAnswer } from "@speeedy/sync";
import { describe, expect, it } from "vitest";
import {
	createSyncController,
	type PageEvents,
	type SavedCursor,
	type SyncGate,
} from "../src/lib/sync/controller.ts";
import type { SyncOutcome } from "../src/lib/sync/engine.ts";
import type { QueueTimers } from "../src/lib/sync/queue.ts";

// The controller decides when a pass runs: only for a signed-in Account with Plus and Sync
// consent, on the events ticket 54 names, and never twice for one change. Passes, the gate,
// the page and the clock are all fakes, so each rule is a few lines.

const synced = (cursor = "gen-1.1"): SyncOutcome => ({
	status: "synced",
	cursor,
	writes: 0,
	uploaded: 0,
	downloaded: 0,
	refused: 0,
	moved: [],
});
const offline: SyncOutcome = { status: "unavailable", reason: "offline" };

function fakeTimers() {
	let next = 1;
	const pending = new Map<number, { ms: number; callback: () => void }>();
	const timers: QueueTimers = {
		after(ms, callback) {
			const handle = next++;
			pending.set(handle, { ms, callback });
			return handle;
		},
		cancel(handle) {
			pending.delete(handle);
		},
	};
	/** Runs every timer set for `ms`, as if that long had passed. */
	const elapse = (ms: number) => {
		for (const [handle, timer] of [...pending]) {
			if (timer.ms !== ms) continue;
			pending.delete(handle);
			timer.callback();
		}
	};
	return { timers, count: () => pending.size, elapse };
}

function fakePage() {
	let handlers: { hidden(): void; visible(): void } | undefined;
	const page: PageEvents = {
		watch(given) {
			handlers = given;
			return () => {
				handlers = undefined;
			};
		},
	};
	return {
		page,
		hide: () => handlers?.hidden(),
		show: () => handlers?.visible(),
		watched: () => handlers !== undefined,
	};
}

const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(
	options: {
		gate?: SyncGate;
		/** The signed-in Account the gate reads. */
		account?: string;
		outcomes?: SyncOutcome[];
		/** The cursor this device holds, saved by `account` (this Account by default). */
		cursor?: string | null;
		savedBy?: string;
	} = {},
) {
	const account = options.account ?? "acct-1";
	const passes: {
		cursor: string | null;
		firstSyncAnswer?: FirstSyncAnswer;
		otherAccount?: boolean;
	}[] = [];
	const outcomes = [...(options.outcomes ?? [])];
	let stored: SavedCursor | null =
		options.cursor == null
			? null
			: { account: options.savedBy ?? account, cursor: options.cursor };
	const questions: { documents: number; otherAccount: boolean }[] = [];
	const results: SyncOutcome[] = [];
	const page = fakePage();
	const clock = fakeTimers();
	const controller = createSyncController({
		gate: async () => ({ gate: options.gate ?? "on", account }),
		pass: async (input) => {
			passes.push(input);
			return outcomes.shift() ?? synced();
		},
		cursor: {
			read: () => stored,
			write: (saved) => {
				stored = saved;
			},
		},
		timers: clock.timers,
		page: page.page,
		onQuestion: (documents, otherAccount) =>
			questions.push({ documents, otherAccount }),
		onOutcome: (outcome) => results.push(outcome),
	});
	return {
		controller,
		passes,
		questions,
		results,
		page,
		clock,
		cursor: () => stored?.cursor ?? null,
		saved: () => stored,
	};
}

describe("who Sync runs for", () => {
	it("runs nothing, reads no page events and keeps no cursor while the gate is off", async () => {
		for (const gate of ["off", "ask"] as const) {
			const { controller, passes, page, cursor } = setup({ gate });
			expect(await controller.start()).toBe(gate);
			controller.changed("rename");
			await controller.pull();
			page.hide();
			await settle();
			expect(passes).toEqual([]);
			expect(page.watched()).toBe(false);
			expect(cursor()).toBeNull();
		}
	});

	it("does nothing before start, even when a change is reported", async () => {
		const { controller, passes } = setup();
		controller.changed("import");
		await settle();
		expect(passes).toEqual([]);
	});

	it("pulls once when the app opens for a signed-in Account with Plus and consent", async () => {
		const { controller, passes, cursor } = setup({ cursor: "gen-1.4" });
		expect(await controller.start()).toBe("on");
		await settle();
		expect(passes).toEqual([{ cursor: "gen-1.4" }]);
		expect(cursor()).toBe("gen-1.1");
	});

	it("starts once however often it is asked", async () => {
		const { controller, passes } = setup();
		await Promise.all([controller.start(), controller.start()]);
		await controller.start();
		await settle();
		expect(passes).toHaveLength(1);
	});
});

describe("when a pass runs", () => {
	it("pushes on each change the reader makes", async () => {
		for (const reason of [
			"pause",
			"session-end",
			"delete",
			"rename",
			"settings",
		] as const) {
			const { controller, passes } = setup();
			await controller.start();
			await settle();
			controller.changed(reason);
			await settle();
			expect(passes, reason).toHaveLength(2);
		}
	});

	it("does not push for a Position saved while playing; the next push carries it", async () => {
		const { controller, passes } = setup();
		await controller.start();
		await settle();
		for (let i = 0; i < 10; i++) controller.changed("position");
		await settle();
		expect(passes).toHaveLength(1);
		controller.changed("pause");
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("pushes when the page hides with a change waiting, and not when nothing changed", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		page.hide();
		await settle();
		expect(passes).toHaveLength(1);
		controller.changed("position");
		page.hide();
		await settle();
		expect(passes).toHaveLength(2);
		// pagehide after visibilitychange: the first one sent it already.
		page.hide();
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("pulls when the tab becomes visible and when a document opens", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		page.show();
		await settle();
		expect(passes).toHaveLength(2);
		await controller.pull();
		expect(passes).toHaveLength(3);
	});

	it("sends a burst of changes in one push", async () => {
		let release: (() => void) | undefined;
		const passes: unknown[] = [];
		const controller = createSyncController({
			gate: async () => ({ gate: "on", account: "acct-1" }),
			pass: (input) => {
				passes.push(input);
				return new Promise((done) => {
					release = () => done(synced());
				});
			},
			cursor: { read: () => null, write: () => undefined },
			timers: fakeTimers().timers,
			page: fakePage().page,
		});
		await controller.start();
		await settle();
		// The app-open pull is in flight: five changes arrive during it.
		for (const reason of [
			"rename",
			"delete",
			"import",
			"pause",
			"settings",
		] as const)
			controller.changed(reason);
		release?.();
		await settle();
		// One more pass carries all five, not five more.
		expect(passes).toHaveLength(2);
		release?.();
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("reruns once when a Position lands while a pass is reading the Library", async () => {
		let release: (() => void) | undefined;
		let count = 0;
		const controller = createSyncController({
			gate: async () => ({ gate: "on", account: "acct-1" }),
			pass: () => {
				count++;
				return new Promise((done) => {
					release = () => done(synced());
				});
			},
			cursor: { read: () => null, write: () => undefined },
			timers: fakeTimers().timers,
			page: fakePage().page,
		});
		await controller.start();
		await settle();
		controller.changed("position");
		release?.();
		await settle();
		expect(count).toBe(2);
	});

	it("keeps the change flagged after a failed pass, so hiding the page tries again", async () => {
		const { controller, passes, page } = setup({
			outcomes: [synced(), offline],
		});
		await controller.start();
		await settle();
		controller.changed("rename");
		await settle();
		expect(passes).toHaveLength(2);
		// A retry is waiting on the ladder; it carries the change. Hiding the page does not
		// start a second pass next to it.
		page.hide();
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("stops reading page events and running passes once stopped", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		controller.stop();
		expect(page.watched()).toBe(false);
		controller.changed("rename");
		await controller.pull();
		await settle();
		expect(passes).toHaveLength(1);
	});
});

describe("a delete's Undo window", () => {
	it("holds pushes until it closes, then sends them in one", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		const release = controller.hold();
		controller.changed("delete");
		page.show();
		await settle();
		expect(passes).toHaveLength(1);
		release();
		await settle();
		expect(passes).toHaveLength(2);
		// Releasing twice changes nothing.
		release();
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("holds a new import 30 s before sending it, so it can still be kept on this device", async () => {
		const { controller, passes, clock } = setup();
		await controller.start();
		await settle();
		controller.changed("import");
		await settle();
		expect(passes).toHaveLength(1);
		// Marked device-only inside the 30 s: the push that follows carries that too.
		controller.changed("rename");
		await settle();
		expect(passes).toHaveLength(1);
		clock.elapse(30_000);
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("still sends a held import when the page goes away", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		controller.changed("import");
		page.hide();
		await settle();
		expect(passes).toHaveLength(2);
	});

	it("does not push on release when nothing changed during the hold", async () => {
		const { controller, passes } = setup();
		await controller.start();
		await settle();
		controller.hold()();
		await settle();
		expect(passes).toHaveLength(1);
	});

	it("still pushes the held delete when the page goes away", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		controller.hold();
		controller.changed("delete");
		page.hide();
		await settle();
		expect(passes).toHaveLength(2);
	});
});

describe("First sync's question", () => {
	it("asks once, runs nothing until the reader answers, then passes the answer", async () => {
		const { controller, passes, questions, cursor } = setup({
			outcomes: [{ status: "question", documents: 12 }],
		});
		await controller.start();
		await settle();
		expect(questions).toEqual([{ documents: 12, otherAccount: false }]);
		expect(cursor()).toBeNull();
		controller.changed("rename");
		await controller.pull();
		await settle();
		expect(passes).toHaveLength(1);

		await controller.answer("keep");
		expect(passes.at(-1)).toEqual({ cursor: null, firstSyncAnswer: "keep" });
		expect(cursor()).toBe("gen-1.1");

		// The answer was for that First sync only.
		controller.changed("rename");
		await settle();
		expect(passes.at(-1)).toEqual({ cursor: "gen-1.1" });
	});

	it("asks it, with no cursor, when this device last synced with another Account", async () => {
		const { controller, passes, questions, saved } = setup({
			account: "acct-b",
			cursor: "gen-a.7",
			savedBy: "acct-a",
			outcomes: [{ status: "question", documents: 3 }],
		});
		await controller.start();
		await settle();
		// Account A's place in its own account says nothing about Account B's.
		expect(passes).toEqual([{ cursor: null, otherAccount: true }]);
		expect(questions).toEqual([{ documents: 3, otherAccount: true }]);
		expect(saved()).toEqual({ account: "acct-a", cursor: "gen-a.7" });

		await controller.answer("keep");
		expect(passes.at(-1)).toEqual({
			cursor: null,
			otherAccount: true,
			firstSyncAnswer: "keep",
		});
		// Synced: the cursor is Account B's now, and the next pass asks nothing.
		expect(saved()).toEqual({ account: "acct-b", cursor: "gen-1.1" });
		controller.changed("rename");
		await settle();
		expect(passes.at(-1)).toEqual({ cursor: "gen-1.1" });
	});

	it("keeps the cursor of the Account that last synced here", async () => {
		const { controller, passes, saved } = setup({
			account: "acct-a",
			cursor: "gen-a.7",
		});
		await controller.start();
		await settle();
		expect(passes).toEqual([{ cursor: "gen-a.7" }]);
		expect(saved()).toEqual({ account: "acct-a", cursor: "gen-1.1" });
	});

	it("tells the page about every outcome", async () => {
		const { controller, results } = setup({ outcomes: [offline] });
		await controller.start();
		await settle();
		expect(results).toEqual([offline]);
	});
});
