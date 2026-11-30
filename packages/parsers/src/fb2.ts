/**
 * FB2 (FictionBook) to Document blocks, with no DOM, so it runs in a Web Worker.
 *
 * An FB2 book is one XML file: a description, one or more bodies made of nested sections, and
 * the pictures as base64 `binary` elements. It is read as XML in one pass through the guarded
 * reader in `xml.ts` (no DTD, no entity beyond XML's own, depth and element limits). Elements
 * are matched by their local name, so the namespace version (2.0, 2.1, 2.2) and its prefix do
 * not matter.
 *
 * Choices that the format leaves open:
 * - Sections are the chapters: a section's title is a heading at its nesting depth (1 to 6),
 *   and a subtitle one level below it. The lines of a title become one heading.
 * - Bodies named `notes` or `comments` hold footnotes and are left out, and so are the
 *   markers in the text that point at them (`<a type="note">`).
 * - Epigraphs and citations are quotations, each line of a poem a paragraph, a table row one
 *   `table-text` block.
 * - The title and language come from `title-info`. The annotation and the cover are not text
 *   of the book.
 * - Pictures become placeholders with their alt text. `binary` elements are never read.
 */
import type { Block, Span } from "@speeedy/contracts";
import { clip, normalizeText, tidyLine } from "./clean";
import { safeHref, tidySpans } from "./html";
import { type BlockSink, ParseFailure } from "./types";
import { readXml } from "./xml";

export const FB2_LIMITS = {
	/** Characters of readable text, as for the main part of a Word package. */
	text: 64 * 1024 * 1024,
	spansPerBlock: 50_000,
	/** Pictures waiting for the paragraph around them to end. */
	waitingImages: 10_000,
} as const;

const MAX_ALT = 1000;
const MAX_TITLE = 200;
const MAX_TITLE_SOURCE = 4000;
const MAX_LANGUAGE = 40;

const NOT_A_BOOK = "This file is not a FictionBook (FB2) book.";
const NOTE_BODIES = new Set(["notes", "comments"]);
/** Elements that each start and end a block of their own. */
const BLOCKS = new Set(["p", "v", "text-author", "date", "empty-line"]);
/** Elements that only end the block before them and the last one inside them. */
const GROUPS = new Set(["poem", "stanza", "annotation", "table"]);
const QUOTES = new Set(["epigraph", "cite"]);

export type Fb2Meta = { title: string | null; language: string | null };

type Level = 1 | 2 | 3 | 4 | 5 | 6;
type OpenSpan = {
	kind: "emphasis" | "strong" | "link";
	href: string;
	start: number;
};

const tooBig = (): ParseFailure =>
	new ParseFailure("too-big", "This book is too large for Speeedy to open.");

const local = (name: string): string => name.slice(name.indexOf(":") + 1);

const level = (depth: number): Level =>
	Math.min(Math.max(depth, 1), 6) as Level;

/** The `href` of a link, whatever prefix its XLink namespace was given. */
function hrefOf(attribs: Record<string, string>): string | undefined {
	for (const key of Object.keys(attribs)) {
		if (local(key) === "href") return attribs[key];
	}
	return undefined;
}

/** How far into a file the root element is looked for. */
const SNIFF_WINDOW = 4096;
const ROOT = /^<(?:[A-Za-z_][\w.-]{0,63}:)?FictionBook[\s/>]/;

/**
 * Whether a file is a FictionBook by its bytes: after an optional BOM and the prolog (the
 * XML declaration, comments, processing instructions, a DOCTYPE), the root element is
 * `FictionBook` under any prefix. Any other root, an HTML page or an RSS feed, is not one.
 */
export function isFictionBook(bytes: Uint8Array): boolean {
	const head = bytes.subarray(0, SNIFF_WINDOW);
	const label =
		head[0] === 0xff && head[1] === 0xfe
			? "utf-16le"
			: head[0] === 0xfe && head[1] === 0xff
				? "utf-16be"
				: "latin1";
	// The markup before the root is ASCII, which every ASCII-compatible encoding (UTF-8,
	// windows-1251, KOI8-R) keeps byte for byte, so latin1 reads it whatever the file says.
	// A UTF-16 decoder drops its own BOM; read as latin1, the UTF-8 one is three characters.
	const text = new TextDecoder(label).decode(head);
	let at = text.startsWith("ï»¿") ? 3 : 0;
	for (;;) {
		while (at < text.length && /\s/.test(text.charAt(at))) at++;
		const rest = text.slice(at, at + 128);
		let end: number;
		if (rest.startsWith("<?")) end = after(text, "?>", at + 2);
		else if (rest.startsWith("<!--")) end = after(text, "-->", at + 4);
		else if (rest.startsWith("<!")) {
			// A DOCTYPE, with an internal subset in brackets if it has one.
			const bracket = text.indexOf("[", at);
			const close = text.indexOf(">", at);
			const subset = bracket !== -1 && (close === -1 || bracket < close);
			end = subset ? after(text, ">", after(text, "]", bracket)) : close + 1;
		} else return ROOT.test(rest);
		if (end <= at) return false;
		at = end;
	}
}

/** The index just past the next `token` from `from`, or 0 when there is none. */
function after(text: string, token: string, from: number): number {
	if (from <= 0) return 0;
	const found = text.indexOf(token, from);
	return found === -1 ? 0 : found + token.length;
}

export function fb2ToBlocks(xml: string, sink: BlockSink): Fb2Meta {
	const path: string[] = [];
	/** Per open element in the body: whether it opened the span on top of `open`. */
	const marked: boolean[] = [];
	const open: OpenSpan[] = [];
	let isBook = false;
	let inBody = false;
	/** Depth of the element whose whole content is being left out, or 0. */
	let skipFrom = 0;

	let parts: string[] = [];
	let length = 0;
	let total = 0;
	let lastSpace = false;
	let spans: Span[] = [];
	let pending: Block[] = [];

	let sections = 0;
	let quotes = 0;
	let rows = 0;
	let heading: Level | null = null;

	let capture: "title" | "language" | null = null;
	let captured = "";
	let title: string | null = null;
	let language: string | null = null;

	const closeSpan = (span: OpenSpan): void => {
		if (length <= span.start || spans.length >= FB2_LIMITS.spansPerBlock)
			return;
		spans.push(
			span.kind === "link"
				? { kind: "link", start: span.start, end: length, href: span.href }
				: { kind: span.kind, start: span.start, end: length },
		);
	};

	const flush = (): void => {
		const queued = pending;
		pending = [];
		let text = parts.join("");
		if (lastSpace) text = text.slice(0, -1);
		if (text !== "") {
			for (const span of open) closeSpan(span);
			const marks = tidySpans(spans, text);
			if (heading !== null) {
				sink.push({ kind: "heading", level: heading, text, spans: marks });
			} else {
				const kind =
					rows > 0 ? "table-text" : quotes > 0 ? "quote" : "paragraph";
				sink.push({ kind, text, spans: marks });
			}
		}
		parts = [];
		length = 0;
		lastSpace = false;
		spans = [];
		for (const span of open) span.start = 0;
		for (const image of queued) sink.push(image);
	};

	const append = (data: string): void => {
		let chunk = normalizeText(data);
		if (chunk === "") return;
		chunk = chunk.replace(/\s+/g, " ");
		if (chunk.charCodeAt(0) === 32 && (length === 0 || lastSpace)) {
			chunk = chunk.slice(1);
		}
		if (chunk === "") return;
		total += chunk.length;
		if (total > FB2_LIMITS.text) throw tooBig();
		lastSpace = chunk.charCodeAt(chunk.length - 1) === 32;
		parts.push(chunk);
		length += chunk.length;
	};

	const separate = (): void => {
		if (length > 0 && !lastSpace) append(" ");
	};

	/** A block boundary. Inside a title or a table row the lines are joined instead. */
	const boundary = (): void => {
		if (heading !== null || rows > 0) separate();
		else flush();
	};

	const openElement = (name: string, attribs: Record<string, string>): void => {
		if (name === "section") {
			flush();
			sections++;
		} else if (name === "title") {
			flush();
			const parent = path[path.length - 2];
			heading = level(
				parent === "section" || parent === "body" ? sections : sections + 1,
			);
		} else if (name === "subtitle") {
			flush();
			heading ??= level(sections + 1);
		} else if (QUOTES.has(name)) {
			flush();
			quotes++;
		} else if (name === "tr") {
			flush();
			rows++;
		} else if (name === "td" || name === "th") {
			separate();
		} else if (BLOCKS.has(name)) {
			boundary();
		} else if (GROUPS.has(name)) {
			flush();
		} else if (name === "image") {
			const raw = (attribs.alt ?? attribs.title ?? "").slice(0, MAX_ALT * 4);
			const alt = clip(tidyLine(normalizeText(raw)), MAX_ALT);
			const image: Block = { kind: "image-placeholder", alt };
			if (length === 0) sink.push(image);
			else if (pending.length < FB2_LIMITS.waitingImages) pending.push(image);
			else throw tooBig();
		}
	};

	const closeElement = (name: string): void => {
		if (name === "section") {
			flush();
			sections--;
		} else if (name === "title" || name === "subtitle") {
			flush();
			heading = null;
		} else if (QUOTES.has(name)) {
			flush();
			quotes--;
		} else if (name === "tr") {
			flush();
			rows--;
		} else if (name === "td" || name === "th") {
			separate();
		} else if (BLOCKS.has(name)) {
			boundary();
		} else if (GROUPS.has(name)) {
			flush();
		}
	};

	/**
	 * The span an element stands for, if it is one. An element of a kind that is already open
	 * adds nothing, since the open one covers all of it, so it opens no span. Without that, an
	 * emphasis nested 64 times around a section would give every block 64 identical spans.
	 */
	const spanFor = (
		name: string,
		attribs: Record<string, string>,
	): OpenSpan | null => {
		const kind =
			name === "emphasis" || name === "strong"
				? name
				: name === "a"
					? "link"
					: null;
		if (kind === null || open.some((span) => span.kind === kind)) return null;
		if (kind !== "link") return { kind, href: "", start: length };
		const href = safeHref(hrefOf(attribs) ?? "");
		return href === null ? null : { kind, href, start: length };
	};

	readXml(xml, {
		open(qualified, attribs) {
			const name = local(qualified);
			path.push(name);
			if (path.length === 1) {
				if (!isBook && name !== "FictionBook") {
					throw new ParseFailure("unsupported", NOT_A_BOOK);
				}
				isBook = true;
				return;
			}
			if (skipFrom > 0) return;
			if (!inBody) {
				if (path.length === 2 && name === "body") {
					if (NOTE_BODIES.has((attribs.name ?? "").toLowerCase())) {
						skipFrom = path.length;
					} else inBody = true;
				} else if (path[1] === "description" && path[2] === "title-info") {
					if (path.length !== 4) return;
					if (name === "book-title" && title === null) capture = "title";
					else if (name === "lang" && language === null) capture = "language";
					captured = "";
				}
				return;
			}
			if (name === "binary" || (name === "a" && attribs.type === "note")) {
				skipFrom = path.length;
				return;
			}
			openElement(name, attribs);
			const span = spanFor(name, attribs);
			if (span !== null) open.push(span);
			marked.push(span !== null);
		},
		close(qualified) {
			const name = local(qualified);
			const depth = path.length;
			path.pop();
			if (skipFrom > 0) {
				if (depth === skipFrom) skipFrom = 0;
				return;
			}
			if (capture !== null && depth === 4) {
				const value = tidyLine(normalizeText(captured));
				if (value !== "") {
					if (capture === "title") title = clip(value, MAX_TITLE);
					else language = clip(value, MAX_LANGUAGE);
				}
				capture = null;
				return;
			}
			if (!inBody) return;
			if (depth === 2) {
				flush();
				inBody = false;
				return;
			}
			if (marked.pop()) {
				const span = open.pop();
				if (span !== undefined) closeSpan(span);
			}
			closeElement(name);
		},
		text(data) {
			if (capture !== null) {
				captured += data.slice(0, MAX_TITLE_SOURCE - captured.length);
			} else if (inBody && skipFrom === 0) {
				append(data);
			}
		},
	});
	// A file cut off in the middle still gives the text it holds.
	flush();
	if (!isBook) throw new ParseFailure("unsupported", NOT_A_BOOK);
	return { title, language };
}
