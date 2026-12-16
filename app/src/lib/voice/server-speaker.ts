import type { Clock } from "@speeedy/engine";
import type { Speaker } from "../reader/listen/speaker.ts";
import type { Render } from "./clip.ts";
import { createClipPlayer, type VoiceAudio } from "./kokoro-speaker.ts";
import { createSentenceQueue } from "./sentence-queue.ts";

export type VoiceStatus =
	| "preparing"
	| "starting"
	| "busy"
	| "offline"
	| "ended"
	| "cap"
	| null;

export function createServerSpeaker(options: {
	audio: VoiceAudio;
	clock: Clock;
	render: Render;
	fallback: Speaker;
	status: (note: VoiceStatus) => void;
}): Speaker {
	const { audio, clock, render, fallback, status } = options;
	const player = createClipPlayer(audio, clock);
	const queue = createSentenceQueue(render);
	let token = 0;
	let usingDevice = false;
	let first = true;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function stop() {
		token++;
		clearTimeout(timer);
		player.stop();
		if (usingDevice) fallback.cancel();
		usingDevice = false;
	}

	return {
		speak(job, handlers) {
			stop();
			const mine = token;
			if (first) {
				first = false;
				status("preparing");
				timer = setTimeout(() => status("starting"), 8000);
			}
			const giveWay = (error?: unknown) => {
				if (mine !== token) return;
				clearTimeout(timer);
				usingDevice = true;
				const reason = error instanceof Error ? error.message : "";
				status(
					reason === "cap" || reason === "ended" || reason === "offline"
						? reason
						: "busy",
				);
				fallback.speak({ ...job, voice: undefined }, handlers);
			};
			const unlock = audio.unlock();
			const clip = queue.prepare(
				job.sentence?.text ?? job.text,
				job.next ?? [],
				job.rate,
			);
			Promise.all([unlock, clip]).then(([ready, rendered]) => {
				if (mine !== token) return;
				if (!ready && audio.context) return handlers.error("blocked");
				player.play(
					rendered,
					job.sentence?.at ?? 0,
					{
						...handlers,
						boundary(offset) {
							clearTimeout(timer);
							status(null);
							handlers.boundary(offset);
						},
					},
					giveWay,
				);
			}, giveWay);
		},
		cancel() {
			stop();
			first = true;
			queue.cancel();
			status(null);
		},
	};
}
