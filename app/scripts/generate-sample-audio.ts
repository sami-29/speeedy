// Pre-generates AAC-LC audio and Word Timings for each built-in sample document.
//
//   node scripts/generate-sample-audio.ts           generate any missing or changed samples
//   node scripts/generate-sample-audio.ts --check   fail if committed files are stale or missing
//   node scripts/generate-sample-audio.ts --fake    use voice-server's offline tone model
//
// This is a manual step, not part of `pnpm build`: it needs the Kokoro model and a Python
// environment. Run it by hand whenever a built-in sample's text changes and commit the files
// it writes. `test:unit` runs `--check`, which fails until you have.
//
// Uses voice-server's Kokoro-82M Python synthesizer locally (CPU, no Modal account needed)
// and gates regeneration on each sample's content hash so unchanged samples are skipped.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLES } from "../src/lib/library/samples.ts";
import type { SampleSentenceTiming } from "../src/lib/voice/sample-audio.ts";
import {
	generateSampleAudio,
	type SampleSynthesizer,
} from "./sample-audio-lib.ts";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = join(appDir, "..");
const voiceServerDir = join(repoDir, "voice-server");
const outDir = join(appDir, "static", "sample-audio");

function pythonCommand(): { cmd: string; prefix: string[] } {
	const winVenv = join(voiceServerDir, ".venv", "Scripts", "python.exe");
	if (existsSync(winVenv)) return { cmd: winVenv, prefix: [] };
	const unixVenv = join(voiceServerDir, ".venv", "bin", "python");
	if (existsSync(unixVenv)) return { cmd: unixVenv, prefix: [] };
	return { cmd: "uv", prefix: ["run", "python"] };
}

function voiceServerSynthesizer(options: {
	fake: boolean;
	kokoroDir?: string;
}): SampleSynthesizer {
	return async ({ sampleId, voice, speed, sentences }) => {
		const tmpAudio = join(
			tmpdir(),
			`speeedy-sample-${sampleId}-${voice}-${Date.now()}.m4a`,
		);
		const { cmd, prefix } = pythonCommand();
		const args = [...prefix, "-m", "speeedy_voice.sample_audio"];
		if (options.fake) args.push("--fake");
		if (options.kokoroDir) args.push("--kokoro-dir", options.kokoroDir);

		const input = JSON.stringify({
			voice,
			speed,
			audioOut: tmpAudio,
			sentences,
		});

		const stdout = await new Promise<string>((resolve, reject) => {
			const child = spawn(cmd, args, {
				cwd: voiceServerDir,
				stdio: ["pipe", "pipe", "pipe"],
			});
			let out = "";
			let err = "";
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				out += chunk;
			});
			child.stderr.on("data", (chunk: string) => {
				err += chunk;
			});
			child.on("error", reject);
			child.on("close", (code) => {
				if (code === 0) resolve(out);
				else {
					reject(
						new Error(
							`voice-server sample_audio exited with code ${code}: ${err.trim()}`,
						),
					);
				}
			});
			child.stdin.end(input);
		});

		try {
			const parsed = JSON.parse(stdout) as {
				seconds: number;
				sentences: SampleSentenceTiming[];
			};
			const audio = new Uint8Array(readFileSync(tmpAudio));
			return {
				audio,
				seconds: parsed.seconds,
				sentences: parsed.sentences,
			};
		} finally {
			rmSync(tmpAudio, { force: true });
		}
	};
}

const args = new Set(process.argv.slice(2));
const checkOnly = args.has("--check");
const fake =
	args.has("--fake") || process.env.SPEEEDY_FAKE_SAMPLE_AUDIO === "1";
const kokoroDir = process.env.KOKORO_DIR;

const report = await generateSampleAudio({
	samples: SAMPLES,
	outDir,
	checkOnly,
	synthesize: voiceServerSynthesizer({ fake, kokoroDir }),
});

if (checkOnly) {
	if (report.stale.length > 0) {
		console.error(
			`sample-audio: stale or missing samples: ${report.stale.join(", ")}. Run \`pnpm --filter @speeedy/app run sample-audio\` to regenerate.`,
		);
		process.exit(1);
	}
	console.log(`sample-audio: ${report.skipped.length} sample(s) up to date.`);
} else {
	console.log(
		`sample-audio: generated ${report.generated.length} (${report.generated.join(", ") || "none"}), skipped ${report.skipped.length}.`,
	);
}
