import { MAX_VOICE_IN_FLIGHT } from "@speeedy/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createInOrder } from "../src/lib/voice/in-order.ts";
import { createLimiter } from "../src/lib/voice/request-limiter.ts";

afterEach(() => vi.unstubAllGlobals());

const open = () => new AbortController().signal;

async function fullSignIn() {
	const { current } = createLimiter();
	for (let i = 0; i < MAX_VOICE_IN_FLIGHT; i++) await current.take(0, open());
	return current;
}

it("forgets a sentence that stops waiting for a place, and gives the place to the next", async () => {
	const requests = await fullSignIn();
	const left = new AbortController();
	const leaving = requests.take(1, left.signal);
	let next = false;
	void requests.take(2, open()).then(() => {
		next = true;
	});
	left.abort();
	await expect(leaving).rejects.toMatchObject({ name: "AbortError" });
	requests.release();
	await vi.waitFor(() => expect(next).toBe(true));
});

it("stops listening for an abort once it holds a place", async () => {
	const requests = await fullSignIn();
	const signal = open();
	const added = vi.spyOn(signal, "addEventListener");
	const removed = vi.spyOn(signal, "removeEventListener");
	const waiting = requests.take(1, signal);
	requests.release();
	await waiting;
	expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
});

// Spec (c)1: a place freed after a refusal goes to the sentence asked first, not to whichever
// sentence happened to be waiting when it freed.
it("gives a freed place to the sentence asked first, whenever it got in line", async () => {
	const requests = await fullSignIn();
	const order: string[] = [];
	const wait = (name: string, turn: number) =>
		requests.take(turn, open()).then(() => order.push(name));
	const next = wait("next", 3);
	const later = wait("later", 3);
	const heard = wait("heard", 1);
	requests.release();
	requests.release();
	await Promise.all([heard, next]);
	expect(order).toEqual(["heard", "next"]);
	requests.release();
	await later;
	expect(order).toEqual(["heard", "next", "later"]);
});

it("ends a Sign-in's requests once, and only while it is current", async () => {
	const limiter = createLimiter();
	const old = limiter.current;
	limiter.end(old);
	expect(old.ended.aborted).toBe(true);
	const current = limiter.current;
	expect(current).not.toBe(old);
	limiter.end(old);
	expect(limiter.current).toBe(current);
	expect(current.ended.aborted).toBe(false);
});

// Security L3: a page in the back/forward cache cannot hear a sign-in change.
it("ends the current Sign-in's requests when the page comes back from the back/forward cache", () => {
	const page = new EventTarget();
	vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
	const limiter = createLimiter();
	const before = limiter.current;
	page.dispatchEvent(
		Object.assign(new Event("pageshow"), { persisted: false }),
	);
	expect(limiter.current).toBe(before);
	page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
	expect(before.ended.aborted).toBe(true);
	expect(limiter.current).not.toBe(before);
});

it("settles work in the order it was asked, whatever order it finishes in", async () => {
	const inOrder = createInOrder();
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
