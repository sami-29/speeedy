import { describe, expect, it } from "vitest";
import {
	filterCommands,
	queryTokens,
	scoreCommand,
	splitWords,
} from "../src/lib/command/filter.ts";

type Command = { id: string; label: string; aliases?: readonly string[] };

const commands: Command[] = [
	{
		id: "pause",
		label: "Pause on punctuation",
		aliases: ["steady pauses"],
	},
	{
		id: "theme-editorial",
		label: "Theme: Editorial (experimental)",
		aliases: ["colour"],
	},
	{
		id: "set-wpm",
		label: "Set WPM",
		aliases: ["speed", "words per minute"],
	},
	{
		id: "word-tick",
		label: "Word Tick",
		aliases: ["tick on each word"],
	},
];

describe("word splitting and tokens", () => {
	it("splits labels and queries into lowercased words without punctuation", () => {
		expect(splitWords("Pause on punctuation")).toEqual([
			"pause",
			"on",
			"punctuation",
		]);
		expect(splitWords("Jump to %")).toEqual(["jump", "to"]);
		expect(splitWords("Theme: Editorial (experimental)")).toEqual([
			"theme",
			"editorial",
			"experimental",
		]);
		expect(queryTokens("  >  Pause, pun!")).toEqual(["pause", "pun"]);
	});

	it("treats an empty or punctuation-only query as no tokens", () => {
		expect(queryTokens("")).toEqual([]);
		expect(queryTokens("  > ")).toEqual([]);
		expect(queryTokens("?!")).toEqual([]);
	});
});

describe("word-prefix scoring", () => {
	it("matches each query token to the start of a display or alias word", () => {
		expect(scoreCommand(commands[0] as Command, "pa pu")).toEqual({
			matchCount: 2,
			matchStrength: 4,
		});
		expect(scoreCommand(commands[0] as Command, "steady")).toEqual({
			matchCount: 1,
			matchStrength: 6,
		});
		expect(scoreCommand(commands[1] as Command, "edit")).toEqual({
			matchCount: 1,
			matchStrength: 4,
		});
		// A prefix must start a word: "tion" is inside punctuation, not at its start.
		expect(scoreCommand(commands[0] as Command, "tion")).toBeUndefined();
	});

	it("prefers the command matching every query token", () => {
		expect(filterCommands(commands, "pa pu").map((entry) => entry.id)).toEqual([
			"pause",
		]);
		// When no command matches every token, the best partial match is kept.
		expect(filterCommands(commands, "pa xx").map((entry) => entry.id)).toEqual([
			"pause",
		]);
		expect(filterCommands(commands, "zz")).toEqual([]);
	});

	it("filters to the best match count, then the best match strength", () => {
		const twoTokens: Command[] = [
			{ id: "full", label: "Alpha Beta" },
			{ id: "one", label: "Alpha Only" },
		];
		expect(filterCommands(twoTokens, "al be").map((entry) => entry.id)).toEqual(
			["full"],
		);

		const sameCount: Command[] = [
			{ id: "short", label: "be g" },
			{ id: "long", label: "Alphabet Be" },
		];
		// Query has three tokens; neither command matches all three, so both have count 2.
		// "long" matches longer tokens, so its match strength wins.
		expect(
			filterCommands(sameCount, "alphabet be g").map((entry) => entry.id),
		).toEqual(["long"]);
	});

	it("returns every command in order for an empty query", () => {
		expect(filterCommands(commands, "").map((entry) => entry.id)).toEqual(
			commands.map((entry) => entry.id),
		);
	});

	it("keeps tied matches in their original order", () => {
		const tied: Command[] = [
			{ id: "first", label: "Theme: Cozy" },
			{ id: "second", label: "Theme: Speedy" },
		];
		expect(filterCommands(tied, "theme").map((entry) => entry.id)).toEqual([
			"first",
			"second",
		]);
	});
});
