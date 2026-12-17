import { describe, expect, it } from "vitest";
import type { SyncOutcome } from "../src/lib/sync/engine.ts";
import {
	createSyncQueue,
	type QueueTimers,
	retryDelay,
} from "../src/lib/sync/queue.ts";
import { emptyServer } from "./fake-account.ts";

// The ladder is the part that is expensive to get wrong in production: too eager and a dead
// network drains the battery, too lazy and a pause never reaches the account. A fake clock
// makes both visible in milliseconds.

function fakeClock() {
	let now = 0;
	let next = 1;
	const pending = new Map<number, { at: number; callback: () => void }>();
	const timers: QueueTimers = {
		after(ms, callback) {
			const handle = next++;
			pending.set(handle, { at: now + ms, callback });
			return handle;
		},
		cancel(handle) {
			pending.delete(handle);
		},
	};
	return {
		timers,
		/** Runs every timer that is due, and lets the promises they start settle. */
		async advance(ms: number) {
			now += ms;
			for (const [handle, timer] of [...pending]) {
				if (timer.at > now) continue;
				pending.delete(handle);
				timer.callback();
			}
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		},
		/** How long the next waiting retry has left, or null when none is waiting. */
		waitingFor: () => {
			const timers = [...pending.values()];
			return timers.length === 0 ? null : timers[0].at - now;
		},
		count: () => pending.size,
	};
}

const synced: SyncOutcome = {
	status: "synced",
	cursor: "gen-1.1",
	writes: 1,
	uploaded: 0,
	usedBytes: 0,
	keptHere: [],
	refused: 0,
	moved: [],
	holdLeftMs: null,
	server: emptyServer(),
};
const offline: SyncOutcome = {
	status: "unavailable",
	reason: "offline",
	detail: undefined,
};

describe("retryDelay", () => {
	it("doubles from 30 seconds and stops at 30 minutes", () => {
		expect(retryDelay(1)).toBe(30_000);
		expect(retryDelay(2)).toBe(60_000);
		expect(retryDelay(3)).toBe(120_000);
		expect(retryDelay(7)).toBe(30 * 60_000);
		expect(retryDelay(50)).toBe(30 * 60_000);
	});
});

describe("the sync queue", () => {
	it("runs one pass per mark, and joins a pass already running", async () => {
		const clock = fakeClock();
		let runs = 0;
		let first = true;
		// Held in an object: a bare `let` assigned only inside a callback narrows to never at the call site.
		const gate: { release?: () => void } = {};
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => {
				runs++;
				if (first) {
					first = false;
					await new Promise<void>((resolve) => {
						gate.release = resolve;
					});
				}
				return synced;
			},
		});
		queue.markDirty("pause");
		queue.markDirty("settings");
		expect(runs).toBe(1);
		gate.release?.();
		await queue.flush();
		expect(runs).toBe(2);
		expect(queue.busy).toBe(false);
	});

	it("waits 30 s after an offline pass, then 60 s", async () => {
		const clock = fakeClock();
		let runs = 0;
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => {
				runs++;
				return offline;
			},
		});
		queue.markDirty("pagehide");
		await queue.flush();
		expect(runs).toBe(1);
		expect(clock.waitingFor()).toBe(30_000);

		await clock.advance(30_000);
		expect(runs).toBe(2);
		expect(clock.waitingFor()).toBe(60_000);

		await clock.advance(60_000);
		expect(runs).toBe(3);
		expect(clock.waitingFor()).toBe(120_000);
	});

	it("caps the wait at 30 minutes however long it keeps failing", async () => {
		const clock = fakeClock();
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => offline,
		});
		queue.markDirty("pagehide");
		await queue.flush();
		for (let attempt = 0; attempt < 12; attempt++)
			await clock.advance(clock.waitingFor() ?? 0);
		expect(clock.waitingFor()).toBe(30 * 60_000);
	});

	it("starts the ladder over after a success", async () => {
		const clock = fakeClock();
		const outcomes: SyncOutcome[] = [offline, synced, offline];
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => outcomes.shift() ?? synced,
		});
		queue.markDirty("pagehide");
		await queue.flush();
		expect(clock.waitingFor()).toBe(30_000);

		await clock.advance(30_000);
		expect(clock.waitingFor()).toBeNull();

		queue.markDirty("pause");
		await queue.flush();
		expect(clock.waitingFor()).toBe(30_000);
	});

	it("does not retry a First sync question, or a signed-out session", async () => {
		const clock = fakeClock();
		const answers: SyncOutcome[] = [
			{ status: "question", documents: 2 },
			{ status: "unavailable", reason: "signed-out", detail: undefined },
		];
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => answers.shift() ?? synced,
		});
		queue.markDirty("import");
		await queue.flush();
		expect(clock.count()).toBe(0);

		queue.markDirty("import");
		await queue.flush();
		expect(clock.count()).toBe(0);
	});

	it("stops cleanly, leaving no timer behind", async () => {
		const clock = fakeClock();
		let runs = 0;
		const queue = createSyncQueue({
			timers: clock.timers,
			run: async () => {
				runs++;
				return offline;
			},
		});
		queue.markDirty("pagehide");
		await queue.flush();
		expect(clock.count()).toBe(1);

		queue.stop();
		expect(clock.count()).toBe(0);
		expect(queue.busy).toBe(false);

		queue.markDirty("pause");
		await queue.flush();
		expect(runs).toBe(1);
	});
});
