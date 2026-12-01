import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packageRoot } from "./helpers";

const sources = readdirSync(join(packageRoot, "src"), { recursive: true })
	.map(String)
	.filter((file) => /\.ts$/.test(file))
	.map((file) => ({
		file,
		text: readFileSync(join(packageRoot, "src", file), "utf8"),
	}));

describe("source rules", () => {
	it("never changes speed through playbackRate; speed is set at generation", () => {
		expect(sources.filter(({ text }) => /playbackRate/.test(text))).toEqual([]);
	});

	it("imports no GPL phonemizer (eSpeak, phonemizer, kokoro-js)", () => {
		const banned =
			/from\s+["'](?:[^"']*espeak[^"']*|phonemizer|kokoro-js)["']/i;
		expect(
			sources.filter(({ text }) => banned.test(text)).map((s) => s.file),
		).toEqual([]);
		const pkg = JSON.parse(
			readFileSync(join(packageRoot, "package.json"), "utf8"),
		);
		const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
		expect(deps.filter((d) => /espeak|phonemizer|kokoro-js/i.test(d))).toEqual(
			[],
		);
	});

	it("does not commit the model or the lexicon data", () => {
		// A hook can set these, and git would then take this folder for the repository root.
		const { GIT_DIR, GIT_WORK_TREE, ...env } = process.env;
		// What git tracks or has staged under this package, as paths relative to it.
		const files = execFileSync("git", ["ls-files", "-z"], {
			cwd: packageRoot,
			encoding: "utf8",
			env,
		}).split("\0");
		expect(files).toContain("test/source.test.ts");
		expect(
			files.filter((f) => /\.(onnx|bin)$|us_(gold|silver)\.json$/.test(f)),
		).toEqual([]);
	});
});
