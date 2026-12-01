import type { Clock } from "@speeedy/engine";
import type { Speaker } from "../reader/listen/speaker.ts";
import type { VoiceAudio } from "./kokoro-speaker.ts";

export type SampleSpeakerOptions = {
	sampleId: string;
	voiceId: string;
	audio: VoiceAudio;
	clock: Clock;
	fetch?: typeof globalThis.fetch;
	fallback?: Speaker;
	onFallback?: () => void;
};

export function createSampleSpeaker(_options: SampleSpeakerOptions): Speaker {
	return {
		speak(_job, handlers) {
			handlers.error("failed");
		},
		cancel() {},
	};
}
