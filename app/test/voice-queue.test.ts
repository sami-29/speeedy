import { expect, it } from "vitest";
import type { Rendered } from "../src/lib/voice/clip.ts";
import { createSentenceQueue } from "../src/lib/voice/sentence-queue.ts";

it("does not spend Voice Hours twice while the first copy of a repeated sentence is still loading", () => {
	const started: string[] = [];
	const queue = createSentenceQueue((text) => {
		started.push(text);
		return new Promise(() => {});
	});
	void queue.prepare("Again.", ["Again.", "Done."], 1);
	expect(started).toEqual(["Again.", "Done."]);
	queue.cancel();
});

it("keeps two requests in flight, fills 15 seconds ahead and cancels old work on a seek", async () => {
	const calls: {
		text: string;
		signal?: AbortSignal | undefined;
		finish: () => void;
	}[] = [];
	const queue = createSentenceQueue(
		(text, _speed, signal) =>
			new Promise<Rendered>((resolve) => {
				calls.push({
					text,
					signal,
					finish: () =>
						resolve({
							ms: 0,
							cached: false,
							words: [],
							samples: new Float32Array(8),
							sampleRate: 1,
						}),
				});
			}),
	);
	const sentences = ["B.", "C.", "D.", "E.", "F."];
	const first = queue.prepare("A.", sentences, 1);
	expect(calls.map((c) => c.text)).toEqual(["A.", "B."]);
	calls[1]?.finish();
	await Promise.resolve();
	await Promise.resolve();
	expect(calls.map((c) => c.text)).toEqual(["A.", "B.", "C."]);
	calls[2]?.finish();
	await Promise.resolve();
	await Promise.resolve();
	expect(calls).toHaveLength(3);
	queue.cancel();
	expect(calls[0]?.signal?.aborted).toBe(true);
	calls[0]?.finish();
	await first.catch(() => {});
	expect(calls).toHaveLength(3);
});
