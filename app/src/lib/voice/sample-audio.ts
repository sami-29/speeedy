import type { Block, Document } from "@speeedy/contracts";
import { isSentenceEnd } from "@speeedy/engine/sentence";
import { SAMPLES, type Sample } from "../library/samples.ts";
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

export function sampleVoiceLike(voice: SampleVoice, label?: string): VoiceLike {
	return {
		voiceURI: `${SAMPLE_VOICE_PREFIX}${voice.id}`,
		name: label ?? voice.name,
		lang: voice.lang,
		localService: false,
		default: false,
	};
}

export function isSampleVoice(voice: VoiceLike | undefined): boolean {
	return voice?.voiceURI.startsWith(SAMPLE_VOICE_PREFIX) ?? false;
}

export function sampleVoiceId(
	voice: VoiceLike | undefined,
): string | undefined {
	if (!voice?.voiceURI.startsWith(SAMPLE_VOICE_PREFIX)) {
		return undefined;
	}
	return voice.voiceURI.slice(SAMPLE_VOICE_PREFIX.length) || undefined;
}

/** The file names of one sample's audio and Word Timings for one voice. */
export function sampleAudioFiles(
	sampleId: string,
	voiceId: string,
): { audio: string; timings: string } {
	return {
		audio: `${sampleId}.${voiceId}.m4a`,
		timings: `${sampleId}.${voiceId}.json`,
	};
}

/** Where those files are served from. */
export function sampleAudioUrls(
	sampleId: string,
	voiceId: string,
): { audio: string; timings: string } {
	const files = sampleAudioFiles(sampleId, voiceId);
	return {
		audio: `/sample-audio/${files.audio}`,
		timings: `/sample-audio/${files.timings}`,
	};
}

/** Same text extraction as `@speeedy/contracts`'s `blockText`, kept local for Node scripts. */
function textOfBlock(block: Block): string {
	return block.kind === "image-placeholder" ? block.alt : block.text;
}

function sameDocument(a: Document, b: Document): boolean {
	if (a.blocks.length !== b.blocks.length) return false;
	for (let i = 0; i < a.blocks.length; i++) {
		const left = a.blocks[i];
		const right = b.blocks[i];
		if (!left || !right) return false;
		if (left.kind !== right.kind) return false;
		if (textOfBlock(left) !== textOfBlock(right)) return false;
	}
	return true;
}

/** Identify which built-in sample `doc` is, if any, by its text and block structure. */
export function sampleForDocument(doc: Document): Sample | undefined {
	return SAMPLES.find((sample) => sameDocument(sample.document, doc));
}

/**
 * Extract the exact sentences Listen will ask a Speaker to say for `doc`, matching
 * `@speeedy/engine`'s `sentenceBounds` (verified against `buildTimeline` in unit tests).
 */
export function extractSampleSentences(doc: Document): ExtractedSentence[] {
	const found: ExtractedSentence[] = [];
	const blocks = doc.blocks
		.filter((block) => block.kind !== "image-placeholder")
		.map((block) => textOfBlock(block))
		.filter((text) => text.trim() !== "");

	for (let b = 0; b < blocks.length; b++) {
		const text = blocks[b] as string;
		const tokens = [...text.matchAll(/\S+/gu)].map((match) => ({
			text: match[0],
			start: match.index ?? 0,
			end: (match.index ?? 0) + match[0].length,
		}));
		if (tokens.length === 0) continue;

		let from = 0;
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i] as (typeof tokens)[number];
			const isEnd = i === tokens.length - 1 || isSentenceEnd(token.text);
			if (!isEnd) continue;
			const first = tokens[from] as (typeof tokens)[number];
			const sentenceText = text.slice(first.start, token.end);
			if (sentenceText.trim() !== "") {
				found.push({
					text: sentenceText,
					blockBreakAfter: i === tokens.length - 1 && b < blocks.length - 1,
				});
			}
			from = i + 1;
		}
	}
	return found;
}
