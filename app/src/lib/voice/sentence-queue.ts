import type { Render, Rendered } from "./clip.ts";

type Entry = {
	text: string;
	controller: AbortController;
	promise?: Promise<Rendered>;
	seconds?: number;
};

/** A failed prefetch belongs to its sentence. Only its turn to speak can trigger fallback. */
export function createSentenceQueue(render: Render) {
	let queue: Entry[] = [];
	let speed = 1;

	function fill() {
		const active = new Set(
			queue
				.filter((entry) => entry.promise && entry.seconds === undefined)
				.map((entry) => entry.text),
		);
		let ahead = 0;
		for (const entry of queue) {
			if (ahead >= 15 || active.size >= 2) break;
			// Use the Worker's estimate until we have the decoded duration.
			if (entry !== queue[0])
				ahead += entry.seconds ?? Math.max(1, entry.text.length / 12 / speed);
			// A repeated sentence can read the first copy from cache once it lands.
			if (entry.promise || active.has(entry.text)) continue;
			active.add(entry.text);
			const { signal } = entry.controller;
			entry.promise = render(entry.text, speed, signal);
			const settled = (seconds: number) => {
				if (signal.aborted) return;
				entry.seconds = seconds;
				fill();
			};
			entry.promise.then(
				(clip) => settled(clip.samples.length / clip.sampleRate),
				() => settled(15),
			);
		}
	}

	function cancel() {
		for (const entry of queue) entry.controller.abort();
		queue = [];
	}

	return {
		prepare(text: string, next: readonly string[], rate: number) {
			queue.shift()?.controller.abort();
			if (rate !== speed) cancel();
			speed = rate;
			const wanted = [text, ...next];
			let same = 0;
			while (same < queue.length && queue[same]?.text === wanted[same]) same++;
			for (const entry of queue.splice(same)) entry.controller.abort();
			for (const sentence of wanted.slice(same)) {
				queue.push({ text: sentence, controller: new AbortController() });
			}
			fill();
			return queue[0]?.promise as Promise<Rendered>;
		},
		cancel,
	};
}
