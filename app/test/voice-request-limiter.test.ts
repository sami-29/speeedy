import { MAX_VOICE_IN_FLIGHT } from "@speeedy/contracts";
import { expect, it, vi } from "vitest";
import { createLimiter, sleep } from "../src/lib/voice/request-limiter.ts";

function fullSession() {
	const { session } = createLimiter();
	for (let i = 0; i < MAX_VOICE_IN_FLIGHT; i++) session.take();
	return session;
}

it("forgets a sentence that stops waiting for a place", async () => {
	const session = fullSession();
	const left = new AbortController();
	const waiting = session.untilFreed(left.signal);
	session.untilFreed(new AbortController().signal);
	expect(session.waiting).toBe(2);
	left.abort();
	await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
	expect(session.waiting).toBe(1);
});

it("stops listening for an abort once a place frees", async () => {
	const session = fullSession();
	const signal = new AbortController().signal;
	const added = vi.spyOn(signal, "addEventListener");
	const removed = vi.spyOn(signal, "removeEventListener");
	const waiting = session.untilFreed(signal);
	session.release();
	await waiting;
	expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
	expect(session.waiting).toBe(0);
});

it("stops listening for an abort once a sleep ends", async () => {
	vi.useFakeTimers();
	try {
		const signal = new AbortController().signal;
		const added = vi.spyOn(signal, "addEventListener");
		const removed = vi.spyOn(signal, "removeEventListener");
		const slept = sleep(1000, signal);
		await vi.advanceTimersByTimeAsync(1000);
		await slept;
		expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
	} finally {
		vi.useRealTimers();
	}
});

it("clears a sleep's timer when it is cut short", async () => {
	vi.useFakeTimers();
	try {
		const cut = new AbortController();
		const slept = sleep(1000, cut.signal);
		cut.abort();
		await expect(slept).rejects.toMatchObject({ name: "AbortError" });
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it("ends the waiting sentences of a session once, and only while it is current", async () => {
	const limiter = createLimiter();
	const old = limiter.session;
	limiter.end(old);
	expect(old.ended.aborted).toBe(true);
	const current = limiter.session;
	expect(current).not.toBe(old);
	limiter.end(old);
	expect(limiter.session).toBe(current);
	expect(current.ended.aborted).toBe(false);
});

it("settles work in the order it was asked, whatever order it finishes in", async () => {
	const { inOrder } = createLimiter();
	let finishFirst = (_: string) => {};
	const order: string[] = [];
	const first = inOrder(
		new Promise<string>((resolve) => {
			finishFirst = resolve;
		}),
	).then((value) => order.push(value));
	const failed = inOrder(Promise.reject(new Error("hash"))).catch(() =>
		order.push("failed"),
	);
	const second = inOrder(Promise.resolve("second")).then((value) =>
		order.push(value),
	);
	finishFirst("first");
	await Promise.all([first, failed, second]);
	expect(order).toEqual(["first", "failed", "second"]);
});
