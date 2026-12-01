import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockText } from "@speeedy/contracts";
import { buildTimeline, sentenceBounds, tokenize } from "@speeedy/engine";
import { afterEach, describe, expect, it } from "vitest";
import {
	generateSampleAudio,
	MAX_PAGES_ASSET_BYTES,
	type SampleSynthesizer,
	sampleContentHash,
} from "../scripts/sample-audio-lib.ts";
import { SAMPLES, type Sample } from "../src/lib/library/samples.ts";
import {
	extractSampleSentences,
	type SampleTimingsFile,
	sampleForDocument,
} from "../src/lib/voice/sample-audio.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "speeedy-sample-audio-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

/** Fake synthesizer that produces deterministic audio bytes and exact word timings. */
function fakeSynthesizer(options: { audioBytes?: number } = {}) {
	const calls: { sampleId: string; voice: string; speed: number }[] = [];
	const audioBytes = options.audioBytes ?? 256;
	const synthesize: SampleSynthesizer = async ({
		sampleId,
		voice,
		speed,
		sentences,
	}) => {
		calls.push({ sampleId, voice, speed });
		let cursor = 0;
		const timed = sentences.map(({ text }) => {
			const words = tokenize(text);
			const start = Number(cursor.toFixed(3));
			const tuples = words.map((word, index) => {
				const wStart = Number((index * 0.25).toFixed(3));
				const wEnd = Number(((index + 1) * 0.25).toFixed(3));
				return [word.start, wStart, wEnd] as const;
			});
			const duration = Math.max(words.length * 0.25, 0.25);
			const end = Number((start + duration).toFixed(3));
			cursor = end + 0.15;
			return { text, start, end, words: tuples };
		});
		const seconds = timed.at(-1)?.end ?? 0;
		return {
			audio: new Uint8Array(audioBytes).fill(0x42),
			seconds,
			sentences: timed,
		};
	};
	return { calls, synthesize };
}

describe("sample audio build step", () => {
	it("generates audio, word timings, and a manifest for every built-in sample", async () => {
		const outDir = makeTempDir();
		const fake = fakeSynthesizer();

		const report = await generateSampleAudio({
			samples: SAMPLES,
			outDir,
			voices: ["af_heart"],
			synthesize: fake.synthesize,
		});

		expect(report.generated).toEqual(SAMPLES.map((s) => s.id));
		expect(report.skipped).toEqual([]);
		expect(fake.calls).toHaveLength(SAMPLES.length);
		expect(existsSync(join(outDir, "manifest.json"))).toBe(true);

		for (const sample of SAMPLES) {
			const audioPath = join(outDir, `${sample.id}.af_heart.m4a`);
			const timingsPath = join(outDir, `${sample.id}.af_heart.json`);
			expect(existsSync(audioPath)).toBe(true);
			expect(existsSync(timingsPath)).toBe(true);

			const timings = JSON.parse(
				readFileSync(timingsPath, "utf8"),
			) as SampleTimingsFile;
			expect(timings.sampleId).toBe(sample.id);
			expect(timings.voice).toBe("af_heart");
			const expectedSentences = extractSampleSentences(
				sample.document,
				sample.language,
			);
			expect(timings.sentences).toHaveLength(expectedSentences.length);
			for (const sentence of timings.sentences) {
				expect(sentence.words).toHaveLength(tokenize(sentence.text).length);
			}
		}
	});

	it("skips every sample (0 synthesizer calls) when nothing changed", async () => {
		const outDir = makeTempDir();
		const first = fakeSynthesizer();
		await generateSampleAudio({
			samples: SAMPLES,
			outDir,
			voices: ["af_heart"],
			synthesize: first.synthesize,
		});

		const second = fakeSynthesizer();
		const report = await generateSampleAudio({
			samples: SAMPLES,
			outDir,
			voices: ["af_heart"],
			synthesize: second.synthesize,
		});

		expect(second.calls).toEqual([]);
		expect(report.generated).toEqual([]);
		expect(report.skipped).toEqual(SAMPLES.map((s) => s.id));
	});

	it("regenerates only the sample whose text changed", async () => {
		const outDir = makeTempDir();
		const first = fakeSynthesizer();
		await generateSampleAudio({
			samples: SAMPLES,
			outDir,
			voices: ["af_heart"],
			synthesize: first.synthesize,
		});

		const edited: Sample[] = SAMPLES.map((sample) => {
			if (sample.id !== "the-lighthouse") return sample;
			const blocks = sample.document.blocks.map((block, index) =>
				index === 1 && block.kind === "paragraph"
					? { ...block, text: `${block.text} A bell rang twice.` }
					: block,
			);
			return { ...sample, document: { ...sample.document, blocks } };
		});

		const second = fakeSynthesizer();
		const report = await generateSampleAudio({
			samples: edited,
			outDir,
			voices: ["af_heart"],
			synthesize: second.synthesize,
		});

		expect(report.generated).toEqual(["the-lighthouse"]);
		expect(report.skipped).toEqual(["welcome", "why-eyes-stop"]);
		expect(second.calls).toEqual([
			{ sampleId: "the-lighthouse", voice: "af_heart", speed: 1 },
		]);
	});

	it("regenerates when the configured voice list changes", async () => {
		const outDir = makeTempDir();
		const first = fakeSynthesizer();
		await generateSampleAudio({
			samples: SAMPLES.slice(0, 1),
			outDir,
			voices: ["af_heart"],
			synthesize: first.synthesize,
		});

		const second = fakeSynthesizer();
		const report = await generateSampleAudio({
			samples: SAMPLES.slice(0, 1),
			outDir,
			voices: ["af_heart", "bm_george"],
			synthesize: second.synthesize,
		});

		expect(report.generated).toEqual([SAMPLES[0]?.id]);
		expect(second.calls.map((c) => c.voice)).toEqual(["af_heart", "bm_george"]);
	});

	it("rejects an audio asset that exceeds the Cloudflare Pages 25 MiB limit", async () => {
		const outDir = makeTempDir();
		const oversized = fakeSynthesizer({
			audioBytes: MAX_PAGES_ASSET_BYTES + 1,
		});

		await expect(
			generateSampleAudio({
				samples: SAMPLES.slice(0, 1),
				outDir,
				voices: ["af_heart"],
				synthesize: oversized.synthesize,
			}),
		).rejects.toThrow(/25 MiB|size|limit/i);
	});

	it("rejects timings whose word count does not match the sentence text", async () => {
		const outDir = makeTempDir();
		const broken: SampleSynthesizer = async ({ sentences }) => ({
			audio: new Uint8Array(64).fill(1),
			seconds: 1,
			sentences: sentences.map(({ text }) => ({
				text,
				start: 0,
				end: 1,
				words: [],
			})),
		});

		await expect(
			generateSampleAudio({
				samples: SAMPLES.slice(0, 1),
				outDir,
				voices: ["af_heart"],
				synthesize: broken,
			}),
		).rejects.toThrow(/word/i);
	});

	it("produces distinct content hashes when text or voices change", () => {
		const base = SAMPLES[0] as Sample;
		const h1 = sampleContentHash(base, ["af_heart"], 1);
		const h2 = sampleContentHash(base, ["bm_george"], 1);
		expect(h1).not.toBe(h2);
	});

	it("identifies a built-in sample from its Document structure", () => {
		const first = SAMPLES[0] as Sample;
		expect(sampleForDocument(first.document)?.id).toBe(first.id);
		expect(
			sampleForDocument({
				version: 1,
				blocks: [{ kind: "paragraph", text: "Not a sample.", spans: [] }],
			}),
		).toBeUndefined();
	});

	it("extracts the exact sentences Listener gets from the Engine Timeline", () => {
		for (const sample of SAMPLES) {
			const timeline = buildTimeline(
				sample.document,
				{},
				{ language: sample.language },
			);
			const fromEngine: string[] = [];
			let i = 0;
			while (i < timeline.frames.length) {
				const { from, to } = sentenceBounds(timeline.frames, i);
				const first = timeline.frames[from];
				const last = timeline.frames[to];
				if (!first || !last) break;
				const block = sample.document.blocks[first.position.block];
				if (block) {
					fromEngine.push(
						blockText(block).slice(first.position.offset, last.end.offset),
					);
				}
				i = to + 1;
			}
			const extracted = extractSampleSentences(
				sample.document,
				sample.language,
			).map((entry) => entry.text);
			expect(extracted).toEqual(fromEngine);
		}
	});
});
