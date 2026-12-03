import type { Page } from "@playwright/test";

/**
 * Stands in a fake AudioContext that always runs and remembers each note it is asked to
 * play: its pitch and when it starts, in seconds on its own clock. Nothing is heard.
 */
export async function recordNotes(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const heard: { hz: number; at: number }[] = [];
		(window as unknown as { __notes: typeof heard }).__notes = heard;
		class Param {
			value = 0;
			setValueAtTime(value: number) {
				this.value = value;
				return this;
			}
			linearRampToValueAtTime() {
				return this;
			}
			exponentialRampToValueAtTime() {
				return this;
			}
			setTargetAtTime() {
				return this;
			}
			cancelScheduledValues() {
				return this;
			}
		}
		class Node {
			connect(next: unknown) {
				return next;
			}
			disconnect() {}
		}
		class Gain extends Node {
			gain = new Param();
		}
		class Filter extends Node {
			type = "lowpass";
			frequency = new Param();
			Q = new Param();
		}
		class Oscillator extends Node {
			type = "sine";
			frequency = new Param();
			onended: (() => void) | null = null;
			start(at = 0) {
				heard.push({ hz: this.frequency.value, at });
			}
			stop() {}
		}
		class Source extends Node {
			buffer: unknown = null;
			loop = false;
			playbackRate = new Param();
			onended: (() => void) | null = null;
			start() {}
			stop() {}
		}
		class Context {
			state = "running";
			sampleRate = 8000;
			destination = new Node();
			baseLatency = 0;
			outputLatency = 0;
			get currentTime() {
				return performance.now() / 1000;
			}
			createGain() {
				return new Gain();
			}
			createOscillator() {
				return new Oscillator();
			}
			createBufferSource() {
				return new Source();
			}
			createBiquadFilter() {
				return new Filter();
			}
			createBuffer(_channels: number, length: number, sampleRate: number) {
				const data = new Float32Array(length);
				return {
					length,
					sampleRate,
					duration: length / sampleRate,
					getChannelData: () => data,
				};
			}
			resume() {
				return Promise.resolve();
			}
			close() {
				this.state = "closed";
				return Promise.resolve();
			}
			addEventListener() {}
			removeEventListener() {}
		}
		Object.defineProperty(window, "AudioContext", {
			value: Context,
			configurable: true,
		});
	});
}

/** Every note played so far. */
export const notesHeard = (page: Page): Promise<{ hz: number; at: number }[]> =>
	page.evaluate(
		() =>
			(window as unknown as { __notes: { hz: number; at: number }[] }).__notes,
	);
