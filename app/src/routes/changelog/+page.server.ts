import { parseChangelog } from "#lib/changelog.ts";
import changelog from "../../../../CHANGELOG.md?raw";
import pkg from "../../../../package.json";

// Read at build time: the page is prerendered from the same file the GitHub releases use.
// The `[Unreleased]` entry is shown under the version the workspace is about to release.
export function load() {
	return { entries: parseChangelog(changelog, pkg.version) };
}
