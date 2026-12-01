// Fails when the engine's tokenizer changes and the voice server's fixture has not.
// The Python port is then checked against the fixture by test_words.py.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { engineWords } from "../scripts/engine-words.ts";

const fixture = join(
	dirname(fileURLToPath(import.meta.url)),
	"fixtures/engine-words.json",
);

describe("voice server text words", () => {
	it("match the engine's tokenizer (regenerate with voice-server/scripts/engine-words.ts)", () => {
		assert.deepEqual(
			JSON.parse(readFileSync(fixture, "utf8")),
			JSON.parse(JSON.stringify(engineWords())),
		);
	});
});
