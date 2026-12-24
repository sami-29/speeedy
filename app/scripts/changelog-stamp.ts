/**
 * A compact stamp of CHANGELOG.md's top entry, computed at build time so the app shell can
 * mark a changelog update without fetching the file. Only the newest `## [..]` section counts:
 * edits to an older release leave the stamp alone.
 */

const ENTRY = /^## \[/;

/** The first `## [...]` section of the changelog, trimmed and with LF line endings. */
export function changelogTopSection(markdown: string): string {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const start = lines.findIndex((line) => ENTRY.test(line));
	if (start === -1) return "";
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (ENTRY.test(lines[i] ?? "")) {
			end = i;
			break;
		}
	}
	return lines.slice(start, end).join("\n").trim();
}

/** FNV-1a over UTF-16 code units, as eight lowercase hex digits. */
function fnv1a(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The build stamp of the changelog's top entry, or `""` when the file has no entry. */
export function changelogStamp(markdown: string): string {
	const top = changelogTopSection(markdown);
	return top === "" ? "" : fnv1a(top);
}
