/**
 * The internal links between public pages: the footer's guide lists and the "Related" list
 * at the end of each search page. Labels are message keys, looked up with `say`, so the
 * unit tests can check that every key has a message and every path is a real public page.
 */
export type GuideLink = { path: string; labelKey: string };

/** The ways to read: the search pages and the reading speed test. */
export const READ_LINKS: readonly GuideLink[] = [
	{ path: "/rsvp-reader", labelKey: "guides_rsvp" },
	{ path: "/pdf-speed-reader", labelKey: "guides_pdf" },
	{ path: "/epub-speed-reader", labelKey: "guides_epub" },
	{ path: "/docx-speed-reader", labelKey: "guides_docx" },
	{ path: "/text-to-speech-reader", labelKey: "guides_tts" },
	{ path: "/adhd-reading-tool", labelKey: "guides_adhd" },
	{ path: "/reading-speed-test", labelKey: "guides_test" },
	{ path: "/spreeder-alternative", labelKey: "guides_spreeder" },
	{ path: "/swiftread-alternative", labelKey: "guides_swiftread" },
];

/** The /learn hub and its articles, named by their headlines. */
export const LEARN_LINKS: readonly GuideLink[] = [
	{ path: "/learn", labelKey: "learn_all_link" },
	{ path: "/learn/what-is-rsvp", labelKey: "learn_rsvp_headline" },
	{ path: "/learn/how-to-read-faster", labelKey: "learn_faster_headline" },
	{ path: "/learn/optimal-recognition-point", labelKey: "learn_orp_headline" },
	{ path: "/learn/average-reading-speed", labelKey: "learn_avg_headline" },
];

const GUIDE_LINKS = [...READ_LINKS, ...LEARN_LINKS];

/**
 * For each search page, the pages a reader of it is most likely to want next: the other file
 * formats, the reader itself and the page that explains it. Never the page itself.
 */
export const RELATED: Readonly<Record<string, readonly string[]>> = {
	"/rsvp-reader": [
		"/learn/what-is-rsvp",
		"/pdf-speed-reader",
		"/epub-speed-reader",
		"/docx-speed-reader",
	],
	"/pdf-speed-reader": [
		"/epub-speed-reader",
		"/docx-speed-reader",
		"/rsvp-reader",
		"/text-to-speech-reader",
	],
	"/epub-speed-reader": [
		"/pdf-speed-reader",
		"/docx-speed-reader",
		"/rsvp-reader",
		"/text-to-speech-reader",
	],
	"/docx-speed-reader": [
		"/pdf-speed-reader",
		"/epub-speed-reader",
		"/rsvp-reader",
		"/text-to-speech-reader",
	],
	"/text-to-speech-reader": [
		"/rsvp-reader",
		"/adhd-reading-tool",
		"/pdf-speed-reader",
		"/epub-speed-reader",
	],
	"/adhd-reading-tool": [
		"/learn/what-is-rsvp",
		"/text-to-speech-reader",
		"/rsvp-reader",
		"/reading-speed-test",
	],
	"/spreeder-alternative": [
		"/rsvp-reader",
		"/reading-speed-test",
		"/learn/what-is-rsvp",
		"/pdf-speed-reader",
	],
	"/swiftread-alternative": [
		"/pdf-speed-reader",
		"/text-to-speech-reader",
		"/rsvp-reader",
		"/spreeder-alternative",
	],
};

/** The related links of a search page, labelled as the footer labels them. */
export const relatedLinks = (path: string): GuideLink[] =>
	(RELATED[path] ?? []).flatMap((target) =>
		GUIDE_LINKS.filter((link) => link.path === target),
	);
