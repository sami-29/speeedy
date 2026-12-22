import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	changelogStamp,
	changelogTopSection,
} from "../scripts/changelog-stamp.ts";
import {
	CHANGELOG_SEEN_KEY,
	hasUnseenChangelog,
	type KeyValueStorage,
	markChangelogSeen,
	readChangelogSeen,
} from "../src/lib/changelog-badge.ts";

function memoryStorage(initial: Record<string, string> = {}) {
	const data = { ...initial };
	const storage: KeyValueStorage = {
		getItem: (key) => data[key] ?? null,
		setItem: (key, value) => {
			data[key] = value;
		},
	};
	return { storage, data };
}

describe("changelog stamp", () => {
	const sample = [
		"# Changelog",
		"",
		"## [Unreleased]",
		"",
		"### Added",
		"- Something new",
		"",
		"## [1.0.0] - 2026-01-01",
		"",
		"### Fixed",
		"- Something old",
	].join("\n");

	it("reads only the top entry", () => {
		expect(changelogTopSection(sample)).toBe(
			"## [Unreleased]\n\n### Added\n- Something new",
		);
		expect(changelogStamp("# Changelog\n")).toBe("");
	});

	it("is compact and stable, and ignores older entries", () => {
		const stamp = changelogStamp(sample);
		expect(stamp).toMatch(/^[0-9a-f]{8}$/);
		expect(changelogStamp(sample.replace(/\n/g, "\r\n"))).toBe(stamp);
		expect(changelogStamp(sample.replace("- Something old", "- Older"))).toBe(
			stamp,
		);
		expect(
			changelogStamp(sample.replace("- Something new", "- Newer")),
		).not.toBe(stamp);
	});

	it("stamps the real CHANGELOG.md", () => {
		const real = readFileSync(
			new URL("../../CHANGELOG.md", import.meta.url),
			"utf8",
		);
		expect(changelogStamp(real)).toMatch(/^[0-9a-f]{8}$/);
	});
});

describe("changelog new mark", () => {
	it("starts new for a build stamp the reader has not seen, and clears once marked", () => {
		const { storage } = memoryStorage();
		expect(CHANGELOG_SEEN_KEY).toBe("speeedy.changelogSeen");
		expect(readChangelogSeen(storage)).toBeNull();
		expect(hasUnseenChangelog("stamp-1", readChangelogSeen(storage))).toBe(
			true,
		);

		markChangelogSeen(storage, "stamp-1");
		expect(readChangelogSeen(storage)).toBe("stamp-1");
		expect(hasUnseenChangelog("stamp-1", readChangelogSeen(storage))).toBe(
			false,
		);
	});

	it("shows new again after a later changelog build", () => {
		const { storage } = memoryStorage({ [CHANGELOG_SEEN_KEY]: "stamp-1" });
		expect(hasUnseenChangelog("stamp-2", readChangelogSeen(storage))).toBe(
			true,
		);
		markChangelogSeen(storage, "stamp-2");
		expect(hasUnseenChangelog("stamp-2", readChangelogSeen(storage))).toBe(
			false,
		);
	});

	it("never marks an unknown or dev stamp", () => {
		expect(hasUnseenChangelog("dev", null)).toBe(false);
		expect(hasUnseenChangelog("", null)).toBe(false);
	});

	it("survives storage that throws or is missing", () => {
		const blocked: KeyValueStorage = {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("blocked");
			},
		};
		expect(readChangelogSeen(blocked)).toBeNull();
		expect(() => markChangelogSeen(blocked, "stamp-1")).not.toThrow();
		expect(readChangelogSeen(null)).toBeNull();
		expect(() => markChangelogSeen(undefined, "stamp-1")).not.toThrow();
	});
});
