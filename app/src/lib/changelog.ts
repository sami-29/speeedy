/**
 * Reads `CHANGELOG.md` (Keep a Changelog format) into entries for `/changelog`, so the page
 * and the GitHub release notes come from one file. Only what the file uses is understood:
 * `## [version] - date` entries, `### Group` headings, `- ` items, **bold**, `code` and
 * [links](url).
 */

export type InlinePart =
	| { kind: "text" | "strong" | "code"; text: string }
	| { kind: "link"; text: string; href: string };

export interface ChangelogGroup {
	heading: string;
	items: InlinePart[][];
}

export interface ChangelogEntry {
	version: string;
	date: string | undefined;
	/** False for the `[Unreleased]` entry, which is shown as the next version. */
	released: boolean;
	groups: ChangelogGroup[];
}

const ENTRY = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;
const GROUP = /^### (.+?)\s*$/;
const ITEM = /^- (.+?)\s*$/;
const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/;
const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;

function inline(text: string): InlinePart[] {
	return text
		.split(INLINE)
		.filter((part) => part !== "")
		.map((part): InlinePart => {
			const link = LINK.exec(part);
			if (link)
				return { kind: "link", text: link[1] ?? "", href: link[2] ?? "" };
			if (part.startsWith("**") && part.endsWith("**"))
				return { kind: "strong", text: part.slice(2, -2) };
			if (part.startsWith("`") && part.endsWith("`"))
				return { kind: "code", text: part.slice(1, -1) };
			return { kind: "text", text: part };
		});
}

/** The entries, newest first as the file lists them. `next` names the `[Unreleased]` one. */
export function parseChangelog(
	markdown: string,
	next: string,
): ChangelogEntry[] {
	const entries: ChangelogEntry[] = [];
	for (const line of markdown.split(/\r?\n/)) {
		const entry = ENTRY.exec(line);
		if (entry) {
			const unreleased = entry[1] === "Unreleased";
			entries.push({
				version: unreleased ? next : (entry[1] ?? ""),
				date: entry[2],
				released: !unreleased,
				groups: [],
			});
			continue;
		}
		const current = entries.at(-1);
		if (!current) continue;
		const group = GROUP.exec(line);
		if (group) {
			current.groups.push({ heading: group[1] ?? "", items: [] });
			continue;
		}
		const item = ITEM.exec(line);
		if (item) current.groups.at(-1)?.items.push(inline(item[1] ?? ""));
	}
	return entries;
}
