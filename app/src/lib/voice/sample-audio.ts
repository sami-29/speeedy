import type { Document } from "@speeedy/contracts";
import type { Sample } from "../library/samples.ts";
import type { VoiceLike } from "../reader/listen/voices.ts";

/** Prefix for pre-generated sample Server Voices in Listen's voice list. */
export const SAMPLE_VOICE_PREFIX = "speeedy:sample/";

/** A Server Voice that ships pre-generated for every built-in sample document. */
export type SampleVoice = {
	readonly id: string;
	readonly name: string;
	readonly lang: string;
};

export const DEFAULT_SAMPLE_VOICES: readonly SampleVoice[] = [
	{ id: "af_heart", name: "Heart (Server Voice)", lang: "en-US" },
];

/** One timed word: UTF-16 offset in its sentence, start and end in seconds from sentence start. */
export type WordTimingTuple = readonly [
	offset: number,
	start: number,
	end: number,
];

/** One sentence inside a pre-generated sample audio file. */
export type SampleSentenceTiming = {
	text: string;
	start: number;
	end: number;
	words: readonly WordTimingTuple[];
};

/** Static JSON sidecar shipped alongside each sample's `.m4a` file. */
export type SampleTimingsFile = {
	version: 1;
	sampleId: string;
	voice: string;
	speed: number;
	seconds: number;
	sentences: readonly SampleSentenceTiming[];
};

/** Static manifest tracking content hashes and file metadata for pre-generated sample audio. */
export type SampleAudioManifest = {
	version: 1;
	speed: number;
	voices: readonly string[];
	samples: Record<
		string,
		{
			contentHash: string;
			voices: Record<
				string,
				{
					audio: string;
					timings: string;
					bytes: number;
					seconds: number;
				}
			>;
		}
	>;
};

export type ExtractedSentence = {
	text: string;
	blockBreakAfter: boolean;
};

export function sampleVoiceLike(
	_voice: SampleVoice,
	_label?: string,
): VoiceLike {
	throw new Error("not implemented");
}

export function isSampleVoice(_voice: VoiceLike | undefined): boolean {
	return false;
}

export function sampleVoiceId(
	_voice: VoiceLike | undefined,
): string | undefined {
	return undefined;
}

export function sampleAudioUrls(
	_sampleId: string,
	_voiceId: string,
): { audio: string; timings: string } {
	throw new Error("not implemented");
}

export function sampleForDocument(_doc: Document): Sample | undefined {
	return undefined;
}

export function extractSampleSentences(
	_doc: Document,
	_language?: string,
): ExtractedSentence[] {
	throw new Error("not implemented");
}
