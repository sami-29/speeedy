import type { Document } from "@speeedy/contracts";
import {
	buildTimeline,
	createEngine,
	createManualClock,
} from "@speeedy/engine";
import { describe, expect, it } from "vitest";
import { keepScreenOn } from "../src/lib/screen-on.ts";

const document: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: "One two three four five.", spans: [] }],
};

/** A wake lock that answers when the test says so, and counts what is held. */
function standIn(refuse = false) {
	const pending: Array<{
		resolve: (sentinel: Sentinel) => void;
		reject: (error: Error) => void;
	}> = [];
	const sentinels: Sentinel[] = [];
	class Sentinel extends EventTarget {
		released = false;
		release() {
			this.released = true;
			this.dispatchEvent(new Event("release"));
			return Promise.resolve();
		}
	}
	const wakeLock = {
		request(type: string) {
			expect(type).toBe("screen");
			return new Promise<Sentinel>((resolve, reject) => {
				pending.push({ resolve, reject });
				if (refuse) reject(new Error("low battery"));
			});
		},
	};
	return {
		wakeLock,
		/** Answers the oldest request not yet answered. */
		grant() {
			const sentinel = new Sentinel();
			sentinels.push(sentinel);
			pending.shift()?.resolve(sentinel);
			return sentinel;
		},
		requests: () => pending.length + sentinels.length,
		held: () => sentinels.filter((s) => !s.released).length,
	};
}

function page(state = "visible") {
	const target = new EventTarget() as EventTarget & { visibilityState: string };
	target.visibilityState = state;
	return {
		document: target,
		show(next: string) {
			target.visibilityState = next;
			target.dispatchEvent(new Event("visibilitychange"));
		},
	};
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: { refuse?: boolean; hidden?: boolean } = {}) {
	const lock = standIn(options.refuse);
	const view = page(options.hidden ? "hidden" : "visible");
	const clock = createManualClock();
	const engine = createEngine({
		clock,
		timeline: buildTimeline(document, { wpm: 300 }),
	});
	const stop = keepScreenOn(engine, {
		wakeLock: lock.wakeLock,
		page: view,
	});
	return { lock, view, engine, clock, stop };
}

describe("keepScreenOn", () => {
	it("holds the screen while the Engine plays and lets go on pause", async () => {
		const { lock, engine } = setup();
		expect(lock.requests()).toBe(0);
		engine.play();
		lock.grant();
		await flush();
		expect(lock.held()).toBe(1);
		engine.pause();
		expect(lock.held()).toBe(0);
	});

	it("lets go when the text ends", async () => {
		const { lock, engine, clock } = setup();
		engine.play();
		lock.grant();
		await flush();
		clock.advance(60_000);
		expect(engine.playing).toBe(false);
		expect(lock.held()).toBe(0);
	});

	it("lets go of a request that arrives after a quick pause", async () => {
		const { lock, engine } = setup();
		engine.play();
		engine.pause();
		lock.grant();
		await flush();
		expect(lock.held()).toBe(0);
	});

	it("asks only once while the first request is still out", async () => {
		const { lock, engine } = setup();
		engine.play();
		engine.pause();
		engine.play();
		expect(lock.requests()).toBe(1);
		lock.grant();
		await flush();
		expect(lock.held()).toBe(1);
	});

	it("lets go when the tab is hidden and asks again when it returns while playing", async () => {
		const { lock, view, engine } = setup();
		engine.play();
		lock.grant();
		await flush();
		view.show("hidden");
		expect(lock.held()).toBe(0);
		view.show("visible");
		lock.grant();
		await flush();
		expect(lock.held()).toBe(1);
	});

	it("does not ask again on return when the Engine is paused", async () => {
		const { lock, view, engine } = setup();
		engine.play();
		lock.grant();
		await flush();
		view.show("hidden");
		engine.pause();
		view.show("visible");
		expect(lock.requests()).toBe(1);
	});

	it("takes the browser's own release when the tab hides, and asks again on return", async () => {
		const { lock, view, engine } = setup();
		engine.play();
		const first = lock.grant();
		await flush();
		await first.release();
		view.show("hidden");
		view.show("visible");
		lock.grant();
		await flush();
		expect(lock.held()).toBe(1);
	});

	it("does not ask while the tab is hidden", () => {
		const { lock, engine } = setup({ hidden: true });
		engine.play();
		expect(lock.requests()).toBe(0);
	});

	it("carries on without a message when the browser refuses", async () => {
		const { lock, engine } = setup({ refuse: true });
		engine.play();
		await flush();
		expect(lock.held()).toBe(0);
		expect(engine.playing).toBe(true);
	});

	it("does nothing where there is no wake lock", () => {
		const view = page();
		const engine = createEngine({
			clock: createManualClock(),
			timeline: buildTimeline(document, { wpm: 300 }),
		});
		const stop = keepScreenOn(engine, { wakeLock: undefined, page: view });
		expect(() => engine.play()).not.toThrow();
		stop();
	});

	it("lets go and stops listening when stopped", async () => {
		const { lock, engine, stop } = setup();
		engine.play();
		lock.grant();
		await flush();
		stop();
		expect(lock.held()).toBe(0);
		engine.pause();
		engine.play();
		expect(lock.requests()).toBe(1);
	});
});
