import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockText } from "../../packages/contracts/src/document.ts";
import { tokenize } from "../../packages/engine/src/tokenizer.ts";
import type { Sample } from "../src/lib/library/samples.ts";
import {
	DEFAULT_SAMPLE_VOICES,
	type ExtractedSentence,
	extractSampleSentences,
	type SampleAudioManifest,
	type SampleSentenceTiming,
	type SampleTimingsFile,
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

/** Deterministic SHA-256 of a sample's text, block structure, configured voices, and speed. */
export function sampleContentHash(
	sample: Sample,
	voices: readonly string[],
	speed: number,
): string {
	const payload = {
		version: 1,
		id: sample.id,
		language: sample.language,
		speed: Number(speed.toFixed(3)),
		voices: [...voices].sort(),
		blocks: sample.document.blocks.map((block) => ({
			kind: block.kind,
			text: blockText(block),
		})),
	};
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function readExistingManifest(outDir: string): SampleAudioManifest | undefined {
	const path = join(outDir, "manifest.json");
	if (!existsSync(path)) return undefined;
	try {
		const parsed = JSON.parse(
			readFileSync(path, "utf8"),
		) as SampleAudioManifest;
		if (parsed && parsed.version === 1 && parsed.samples) return parsed;
	} catch {
		return undefined;
	}
	return undefined;
}

function validateSynthesized(
	sampleId: string,
	voice: string,
	extracted: readonly ExtractedSentence[],
	result: SynthesizedSample,
): void {
	if (result.audio.byteLength === 0) {
		throw new Error(`Sample ${sampleId} (${voice}) produced empty audio.`);
	}
	if (result.audio.byteLength > MAX_PAGES_ASSET_BYTES) {
		throw new Error(
			`Sample ${sampleId} (${voice}) is ${result.audio.byteLength} bytes, exceeding the 25 MiB Cloudflare Pages asset limit.`,
		);
	}
	if (result.sentences.length !== extracted.length) {
		throw new Error(
			`Sample ${sampleId} (${voice}) returned ${result.sentences.length} sentences, expected ${extracted.length}.`,
		);
	}
	let prevEnd = 0;
	for (let i = 0; i < extracted.length; i++) {
		const want = extracted[i] as ExtractedSentence;
		const got = result.sentences[i] as SampleSentenceTiming;
		if (got.text !== want.text) {
			throw new Error(
				`Sample ${sampleId} (${voice}) sentence ${i} text mismatch.`,
			);
		}
		const expectedWords = tokenize(want.text).length;
		if (got.words.length !== expectedWords) {
			throw new Error(
				`Sample ${sampleId} (${voice}) sentence ${i} has ${got.words.length} timed words, expected ${expectedWords} words.`,
			);
		}
		if (got.start < prevEnd - 0.002 || got.end < got.start) {
			throw new Error(
				`Sample ${sampleId} (${voice}) sentence ${i} has non-monotonic timings.`,
			);
		}
		prevEnd = got.end;
	}
}

function filesExist(
	outDir: string,
	sampleId: string,
	voices: readonly string[],
): boolean {
	for (const voice of voices) {
		if (!existsSync(join(outDir, `${sampleId}.${voice}.m4a`))) return false;
		if (!existsSync(join(outDir, `${sampleId}.${voice}.json`))) return false;
	}
	return true;
}

/**
 * Generate static `.m4a` audio, `.json` Word Timings, and `manifest.json` for each built-in
 * sample document. Skips any sample whose content hash matches the manifest and whose files
 * are already present on disk.
 */
export async function generateSampleAudio(
	options: GenerateSampleAudioOptions,
): Promise<GenerateSampleAudioReport> {
	const voices = options.voices ?? DEFAULT_SAMPLE_VOICES.map((v) => v.id);
	const speed = options.speed ?? 1;
	const existing = readExistingManifest(options.outDir);

	const generated: string[] = [];
	const skipped: string[] = [];
	const stale: string[] = [];
	const nextSamples: SampleAudioManifest["samples"] = {};

	if (!options.checkOnly) {
		mkdirSync(options.outDir, { recursive: true });
	}

	let manifestChanged =
		!existing ||
		existing.speed !== speed ||
		existing.voices.length !== voices.length ||
		existing.voices.some((v, i) => v !== voices[i]);

	for (const sample of options.samples) {
		const contentHash = sampleContentHash(sample, voices, speed);
		const prev = existing?.samples[sample.id];
		const upToDate =
			prev?.contentHash === contentHash &&
			filesExist(options.outDir, sample.id, voices) &&
			voices.every((voice) => Boolean(prev.voices[voice]));

		if (upToDate && prev) {
			skipped.push(sample.id);
			nextSamples[sample.id] = prev;
			continue;
		}

		if (options.checkOnly) {
			stale.push(sample.id);
			continue;
		}

		const extracted = extractSampleSentences(sample.document, sample.language);
		const voiceEntries: SampleAudioManifest["samples"][string]["voices"] = {};

		for (const voice of voices) {
			const synthesized = await options.synthesize({
				sampleId: sample.id,
				voice,
				speed,
				sentences: extracted,
			});
			validateSynthesized(sample.id, voice, extracted, synthesized);

			const audioFile = `${sample.id}.${voice}.m4a`;
			const timingsFile = `${sample.id}.${voice}.json`;
			const timingsPayload: SampleTimingsFile = {
				version: 1,
				sampleId: sample.id,
				voice,
				speed,
				seconds: synthesized.seconds,
				sentences: synthesized.sentences,
			};

			writeFileSync(join(options.outDir, audioFile), synthesized.audio);
			writeFileSync(
				join(options.outDir, timingsFile),
				`${JSON.stringify(timingsPayload, null, "\t")}\n`,
				"utf8",
			);

			voiceEntries[voice] = {
				audio: `/sample-audio/${audioFile}`,
				timings: `/sample-audio/${timingsFile}`,
				bytes: synthesized.audio.byteLength,
				seconds: synthesized.seconds,
			};
		}

		nextSamples[sample.id] = { contentHash, voices: voiceEntries };
		generated.push(sample.id);
		manifestChanged = true;
	}

	if (
		existing &&
		Object.keys(existing.samples).length !== Object.keys(nextSamples).length
	) {
		manifestChanged = true;
	}

	const manifest: SampleAudioManifest = {
		version: 1,
		speed,
		voices: [...voices],
		samples: nextSamples,
	};

	if (!options.checkOnly && manifestChanged) {
		writeFileSync(
			join(options.outDir, "manifest.json"),
			`${JSON.stringify(manifest, null, "\t")}\n`,
			"utf8",
		);
	}

	return { generated, skipped, stale, manifest };
}
