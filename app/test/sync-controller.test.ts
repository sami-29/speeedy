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
import { emptyServer } from "./fake-account.ts";

// The controller decides when a pass runs: only for a signed-in Account with Plus and Sync
// consent, on the events ticket 54 names, and never twice for one change. Passes, the gate,
// the page and the clock are all fakes, so each rule is a few lines.

const synced = (cursor = "gen-1.1"): SyncOutcome => ({
	status: "synced",
	cursor,
	writes: 0,
	uploaded: 0,
	usedBytes: 0,
	keptHere: [],
	refused: 0,
	moved: [],
	holdLeftMs: null,
	server: emptyServer(),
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

const noAccounts = {
	signedIn: async () => undefined,
	accountsSeen: async () => [],
};

const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(
	options: {
		gate?: SyncGate;
		/** The signed-in Account the gate reads; null signed out, undefined when it cannot tell. */
		account?: string | null;
		/** The Accounts signed in on this device before. */
		seen?: string[];
		outcomes?: SyncOutcome[];
		/** The cursor this device holds, saved by `account` (this Account by default). */
		cursor?: string | null;
		savedBy?: string;
		/** The Account each later gate reading finds, in order; then `account` again. */
		later?: (string | null)[];
	} = {},
) {
	const account =
		options.account === undefined && !("account" in options)
			? "acct-1"
			: options.account;
	const seen = [...(options.seen ?? [])];
	const signedIn: (string | null)[] = [];
	/** When each sign-in reading was taken, by the controller's clock. */
	const readAt: number[] = [];
	let time = 1_000;
	let gateReads = 0;
	const later = [...(options.later ?? [])];
	const passes: {
		cursor: string | null;
		firstSyncAnswer?: FirstSyncAnswer;
		account?: string;
		otherAccount?: string;
		sendHeld?: boolean;
	}[] = [];
	const outcomes = [...(options.outcomes ?? [])];
	let stored: SavedCursor | null =
		options.cursor == null
			? null
			: {
					account: options.savedBy ?? account ?? null,
					cursor: options.cursor,
				};
	const questions: { documents: number; otherAccount: boolean }[] = [];
	const results: SyncOutcome[] = [];
	let accountChanges = 0;
	const page = fakePage();
	const clock = fakeTimers();
	const controller = createSyncController({
		gate: async () => {
			// The answer comes back later than the request went out.
			time += 50;
			gateReads++;
			const found = gateReads > 1 && later.length > 0 ? later.shift() : account;
			return { gate: options.gate ?? "on", account: found };
		},
		now: () => time,
		device: {
			async signedIn(given, at) {
				signedIn.push(given);
				readAt.push(at);
				if (given !== null && !seen.includes(given)) seen.push(given);
			},
			accountsSeen: async () => [...seen],
		},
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
		onAccountChanged: () => {
			accountChanges++;
		},
	});
	return {
		accountChanges: () => accountChanges,
		controller,
		passes,
		questions,
		results,
		page,
		clock,
		cursor: () => stored?.cursor ?? null,
		saved: () => stored,
		signedIn,
		readAt,
		gateReads: () => gateReads,
		advance: (ms: number) => {
			time += ms;
		},
	};
}

describe("who Sync runs for", () => {
	it("runs nothing and keeps no cursor while the gate is off", async () => {
		for (const gate of ["off", "ask"] as const) {
			const { controller, passes, page, cursor } = setup({ gate });
			expect(await controller.start()).toBe(gate);
			controller.changed("rename");
			await controller.pull();
			page.hide();
			await settle();
			expect(passes).toEqual([]);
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
		expect(passes).toEqual([{ cursor: "gen-1.4", account: "acct-1" }]);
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
			device: noAccounts,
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
			device: noAccounts,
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

describe("a new import's hold (security review of issue 110, H2, M3)", () => {
	// The Library holds each new document for 30 s itself (library/store.ts); the merge leaves
	// it out of every pass but one the page sends as it goes away.
	const leftHeld = (holdLeftMs: number): SyncOutcome => ({
		status: "synced",
		cursor: "gen-1.1",
		writes: 0,
		uploaded: 0,
		usedBytes: 0,
		keptHere: [],
		refused: 0,
		moved: [],
		holdLeftMs,
		server: emptyServer(),
	});

	it("asks only the pass the page sends as it goes away to send held imports", async () => {
		const { controller, passes, page } = setup();
		await controller.start();
		await settle();
		controller.changed("import");
		await settle();
		page.show();
		await settle();
		expect(passes.map((each) => each.sendHeld)).toEqual([
			undefined,
			undefined,
			undefined,
		]);
		controller.changed("position");
		page.hide();
		await settle();
		expect(passes.at(-1)?.sendHeld).toBe(true);
		// The next ordinary pass holds them again.
		page.show();
		await settle();
		expect(passes.at(-1)?.sendHeld).toBeUndefined();
	});

	it("runs again when the import a pass left held may go up", async () => {
		const { controller, passes, clock } = setup({
			outcomes: [leftHeld(30_000), leftHeld(12_000)],
		});
		await controller.start();
		await settle();
		expect(passes).toHaveLength(1);
		clock.elapse(30_000);
		await settle();
		expect(passes).toHaveLength(2);
		clock.elapse(12_000);
		await settle();
		expect(passes).toHaveLength(3);
		expect(clock.count()).toBe(0);
	});

	it("sends an import held since before Sync started when the page goes away", async () => {
		// Imported in the reader's onMount, before the layout started Sync: no change reached it.
		const { controller, passes, page } = setup({
			outcomes: [leftHeld(30_000)],
		});
		controller.changed("import");
		await controller.start();
		await settle();
		expect(passes).toEqual([{ cursor: null, account: "acct-1" }]);
		page.hide();
		await settle();
		expect(passes.at(-1)).toEqual({
			cursor: "gen-1.1",
			account: "acct-1",
			sendHeld: true,
		});
	});

	it("forgets the follow-up once stopped", async () => {
		const { controller, passes, clock } = setup({
			outcomes: [leftHeld(30_000)],
		});
		await controller.start();
		await settle();
		controller.stop();
		clock.elapse(30_000);
		await settle();
		expect(passes).toHaveLength(1);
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
		expect(passes.at(-1)).toEqual({
			cursor: null,
			account: "acct-1",
			firstSyncAnswer: "keep",
		});
		expect(cursor()).toBe("gen-1.1");

		// The answer was for that First sync only.
		controller.changed("rename");
		await settle();
		expect(passes.at(-1)).toEqual({ cursor: "gen-1.1", account: "acct-1" });
	});

	it("tells the device who is signed in, whatever the gate, unless it cannot tell", async () => {
		for (const gate of ["on", "ask", "off"] as const) {
			const { controller, signedIn } = setup({ gate, account: "acct-b" });
			await controller.start();
			expect(signedIn).toEqual(["acct-b"]);
		}
		const out = setup({ gate: "off", account: null });
		await out.controller.start();
		expect(out.signedIn).toEqual([null]);
		const offlineGate = setup({ gate: "off", account: undefined });
		await offlineGate.controller.start();
		expect(offlineGate.signedIn).toEqual([]);
	});

	it("says another Account used this device when one was signed in here before (issue 111)", async () => {
		const { controller, passes, questions } = setup({
			account: "acct-b",
			seen: ["acct-a"],
			outcomes: [{ status: "question", documents: 3 }],
		});
		await controller.start();
		await settle();
		expect(passes).toEqual([
			{ cursor: null, account: "acct-b", otherAccount: "acct-a" },
		]);
		expect(questions).toEqual([{ documents: 3, otherAccount: true }]);
	});

	it("says another Account used this device when only its cursor here says so (Gate M5)", async () => {
		// A Library from before this build: no Accounts recorded, but A's cursor is here.
		const { controller, passes } = setup({
			account: "acct-b",
			cursor: "gen-a.7",
			savedBy: "acct-a",
		});
		await controller.start();
		await settle();
		expect(passes).toEqual([
			{ cursor: null, account: "acct-b", otherAccount: "acct-a" },
		]);
	});

	it("starts First sync over when the cursor here is another Account's", async () => {
		const { controller, passes, saved } = setup({
			account: "acct-b",
			cursor: "gen-a.7",
			savedBy: "acct-a",
			seen: ["acct-a"],
		});
		await controller.start();
		await settle();
		// Account A's place in its own account says nothing about Account B's.
		expect(passes[0]?.cursor).toBeNull();
		expect(saved()).toEqual({ account: "acct-b", cursor: "gen-1.1" });
	});

	it("keeps the cursor of the Account that last synced here", async () => {
		const { controller, passes, saved } = setup({
			account: "acct-a",
			cursor: "gen-a.7",
		});
		await controller.start();
		await settle();
		expect(passes).toEqual([{ cursor: "gen-a.7", account: "acct-a" }]);
		expect(saved()).toEqual({ account: "acct-a", cursor: "gen-1.1" });
	});

	it("tells the page about every outcome", async () => {
		const { controller, results } = setup({ outcomes: [offline] });
		await controller.start();
		await settle();
		expect(results).toEqual([offline]);
	});
});

describe("who is signed in on this device (Gate L1)", () => {
	it("stamps each reading with when the gate was asked, not when it answered", async () => {
		const { controller, readAt } = setup();
		await controller.start();
		expect(readAt).toEqual([1_000]);
	});

	it("forgets who was signed in when a pass finds the session signed out", async () => {
		const { controller, signedIn, readAt } = setup({
			outcomes: [{ status: "unavailable", reason: "signed-out" }],
		});
		await controller.start();
		await settle();
		expect(signedIn).toEqual(["acct-1", null]);
		expect(readAt).toEqual([1_000, 1_050]);
	});

	it("keeps who is signed in through a pass that could not tell", async () => {
		const { controller, signedIn } = setup({ outcomes: [offline] });
		await controller.start();
		await settle();
		expect(signedIn).toEqual(["acct-1"]);
	});
});

describe("another Account signing in elsewhere (R2)", () => {
	it("stops, and says so once, when the server answers for another Account", async () => {
		const { controller, passes, page, accountChanges } = setup({
			outcomes: [{ status: "unavailable", reason: "account-changed" }],
		});
		await controller.start();
		await settle();
		expect(accountChanges()).toBe(1);
		controller.changed("rename");
		await controller.pull();
		page.hide();
		await settle();
		expect(passes).toHaveLength(1);
		expect(page.watched()).toBe(false);
	});
});

describe("a page that comes back (R5)", () => {
	it("sends held imports only in a pass that runs while the page is away", async () => {
		let release: (() => void) | undefined;
		const passes: { sendHeld?: boolean }[] = [];
		const page = fakePage();
		const controller = createSyncController({
			gate: async () => ({ gate: "on", account: "acct-1" }),
			device: noAccounts,
			pass: (input) => {
				passes.push(input);
				return new Promise((done) => {
					release = () => done(synced());
				});
			},
			cursor: { read: () => null, write: () => undefined },
			timers: fakeTimers().timers,
			page: page.page,
		});
		await controller.start();
		await settle();
		controller.changed("rename");
		// Hidden while the first pass runs, then back before the next one starts.
		page.hide();
		page.show();
		release?.();
		await settle();
		release?.();
		await settle();
		expect(passes.length).toBeGreaterThan(1);
		expect(passes.slice(1).every((each) => each.sendHeld !== true)).toBe(true);
	});
});

describe("a page that comes back after a while (issue 113, L1)", () => {
	it("reads the gate again, and starts over when someone else is signed in", async () => {
		const sync = setup({ later: ["acct-2"] });
		await sync.controller.start();
		await settle();
		sync.advance(10 * 60_000);
		sync.page.show();
		await settle();
		expect(sync.gateReads()).toBe(2);
		expect(sync.signedIn).toEqual(["acct-1", "acct-2"]);
		expect(sync.accountChanges()).toBe(1);
	});

	it("does not read it again when the page was away only briefly", async () => {
		const sync = setup({ later: ["acct-2"] });
		await sync.controller.start();
		await settle();
		sync.advance(30_000);
		sync.page.show();
		await settle();
		expect(sync.gateReads()).toBe(1);
		expect(sync.accountChanges()).toBe(0);
	});

	it("notices a sign-out with Sync off, so what is made next is nobody's", async () => {
		const sync = setup({ gate: "off", later: [null] });
		await sync.controller.start();
		sync.advance(10 * 60_000);
		sync.page.show();
		await settle();
		expect(sync.signedIn).toEqual(["acct-1", null]);
		expect(sync.passes).toEqual([]);
	});
});

// Security review of ticket 56, H1: the sign-out's removal starts only once Sync is still.
describe("a last pass before signing out", () => {
	it("runs one, waits for a pass already queued behind it, and stops", async () => {
		const waiting: (() => void)[] = [];
		let finished = 0;
		const controller = createSyncController({
			gate: async () => ({ gate: "on", account: "acct-1" }),
			device: noAccounts,
			pass: () =>
				new Promise((done) => {
					waiting.push(() => {
						finished++;
						done({ ...synced(), writes: finished } as SyncOutcome);
					});
				}),
			cursor: { read: () => null, write: () => undefined },
			timers: fakeTimers().timers,
			page: fakePage().page,
		});
		await controller.start();
		await settle();
		// The opening pass is in flight, and this change has it run again.
		controller.changed("rename");
		const last = controller.finish();
		let done = false;
		void last.then(() => {
			done = true;
		});
		waiting.shift()?.();
		await settle();
		expect(done).toBe(false);
		expect(waiting).toHaveLength(1);
		waiting.shift()?.();
		expect(await last).toMatchObject({ status: "synced", writes: 2 });
		controller.changed("rename");
		await settle();
		expect(waiting).toEqual([]);
	});

	it("runs while a delete can still be undone, and is null before Sync is on", async () => {
		const { controller, passes } = setup();
		await controller.start();
		await settle();
		controller.hold();
		expect(await controller.finish()).toMatchObject({ status: "synced" });
		expect(passes).toHaveLength(2);

		const off = setup({ gate: "off" });
		await off.controller.start();
		expect(await off.controller.finish()).toBeNull();
	});
});
