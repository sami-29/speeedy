import type { Sample } from "../src/lib/library/samples.ts";
import type {
	ExtractedSentence,
	SampleAudioManifest,
	SampleSentenceTiming,
} from "../src/lib/voice/sample-audio.ts";

/** Cloudflare Pages single-asset size limit (25 MiB). */
export const MAX_PAGES_ASSET_BYTES = 25 * 1024 * 1024;

export type SynthesizedSample = {
	audio: Uint8Array;
	seconds: number;
	sentences: readonly SampleSentenceTiming[];
};

export type SampleSynthesizer = (request: {
	sampleId: string;
	voice: string;
	speed: number;
	sentences: readonly ExtractedSentence[];
}) => Promise<SynthesizedSample>;

export type GenerateSampleAudioOptions = {
	samples: readonly Sample[];
	outDir: string;
	voices?: readonly string[];
	speed?: number;
	synthesize: SampleSynthesizer;
	checkOnly?: boolean;
};

export type GenerateSampleAudioReport = {
	generated: string[];
	skipped: string[];
	stale: string[];
	manifest: SampleAudioManifest;
};

export function sampleContentHash(
	_sample: Sample,
	_voices: readonly string[],
	_speed: number,
): string {
	throw new Error("not implemented");
}

export async function generateSampleAudio(
	_options: GenerateSampleAudioOptions,
): Promise<GenerateSampleAudioReport> {
	throw new Error("not implemented");
}
