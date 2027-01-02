import { readFileSync } from "node:fs";
import {
	AI_HOSTS,
	EVENTS,
	eventList,
	renderEventListMarkdown,
} from "@speeedy/contracts";
import { describe, expect, it } from "vitest";
import { legalEdition } from "../src/lib/legal/edition.ts";
import {
	eventListDocument,
	inlineParts,
	publishedEventList,
} from "../src/lib/legal/event-list.ts";
import { plusFigures } from "../src/lib/legal/figures.ts";
import {
	LAWYER_REVIEW_PENDING,
	PLUS_ON_SALE,
} from "../src/lib/legal/status.ts";
import {
	PLAY_ROWS,
	PROCESSORS,
	RETENTION_ROWS,
} from "../src/lib/legal/tables.ts";
import { PUBLIC_PAGES } from "../src/lib/seo/pages.ts";

const root = new URL("../../", import.meta.url);
const read = (path: string): string =>
	readFileSync(new URL(path, root), "utf8");

const messages = JSON.parse(read("app/messages/en.json")) as Record<
	string,
	string
>;
const text = (key: string): string => {
	const value = messages[key];
	if (!value) throw new Error(`missing message ${key}`);
	return value;
};
const copyOf = (prefix: string): [string, string][] =>
	Object.entries(messages).filter(([key]) => key.startsWith(`${prefix}_`));
const joined = (prefix: string): string =>
	copyOf(prefix)
		.map(([, value]) => value)
		.join("\n");
const legalCopy = (): [string, string][] => [
	...copyOf("legal"),
	...copyOf("privacy"),
	...copyOf("terms"),
	...copyOf("events"),
];

const PAGES = [
	{ prefix: "privacy", path: "/privacy" },
	{ prefix: "terms", path: "/terms" },
	{ prefix: "events", path: "/privacy/events" },
] as const;

describe("the pages are in the sitemap registry", () => {
	it("lists /privacy, /terms and the event list once each, with a real lastmod", () => {
		const today = new Date().toISOString().slice(0, 10);
		for (const page of PAGES) {
			const found = PUBLIC_PAGES.filter((p) => p.path === page.path);
			expect(found, page.path).toHaveLength(1);
			expect(found[0]?.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect((found[0]?.lastmod ?? "") <= today).toBe(true);
		}
	});
});

describe("titles and descriptions", () => {
	for (const page of PAGES) {
		it(`${page.path}: title within 60 characters and ends with the brand`, () => {
			const title = text(`${page.prefix}_title`);
			expect(title.length).toBeLessThanOrEqual(60);
			expect(title.endsWith(" | Speeedy")).toBe(true);
		});

		it(`${page.path}: description within 155 characters`, () => {
			const description = text(`${page.prefix}_description`);
			expect(description.length).toBeGreaterThan(40);
			expect(description.length).toBeLessThanOrEqual(155);
		});
	}

	it("uses plain names for the two legal pages, as the route table says", () => {
		expect(text("privacy_title")).toBe("Privacy Policy | Speeedy");
		expect(text("terms_title")).toBe("Terms of Service | Speeedy");
	});

	it("gives every page its own title and description", () => {
		const titles = PAGES.map((p) => text(`${p.prefix}_title`));
		const descriptions = PAGES.map((p) => text(`${p.prefix}_description`));
		expect(new Set(titles).size).toBe(PAGES.length);
		expect(new Set(descriptions).size).toBe(PAGES.length);
	});
});

describe("awaiting lawyer review", () => {
	it("has cleared the review banner for launch", () => {
		expect(LAWYER_REVIEW_PENDING).toBe(false);
	});

	it("says so in words a reader can read", () => {
		expect(text("legal_status")).toMatch(/awaiting lawyer review/i);
	});
});

describe("copy rules for the legal pages", () => {
	it("never says 'best' or promises a speed multiplier", () => {
		for (const [key, value] of legalCopy()) {
			expect(value, key).not.toMatch(/\bbest\b/i);
			expect(value, key).not.toMatch(/\b\d+(\.\d+)?\s?(x|times)\b/i);
		}
	});

	it("never says 'no tracking' or 'no data collection' (ticket 34, rule 6)", () => {
		for (const [key, value] of legalCopy()) {
			expect(value, key).not.toMatch(
				/\bno (?:data collection|tracking(?! pixels))\b/i,
			);
			expect(value, key).not.toMatch(/\bwe (do not|don't) (track|collect)\b/i);
		}
	});

	it("does not name Umami as a processor (1.x only, gone at cutover)", () => {
		for (const [key, value] of legalCopy()) {
			expect(value, key).not.toMatch(/umami/i);
		}
	});

	it("has no empty message and no leftover placeholder", () => {
		for (const [key, value] of legalCopy()) {
			expect(value.trim(), key).not.toBe("");
			expect(value, key).not.toMatch(/\b(TODO|TBD|lorem)\b/i);
		}
	});
});

describe("the privacy policy follows the ticket 56 draft, amended by ticket 43", () => {
	const privacy = joined("privacy");

	it("opens with the short version, word for word", () => {
		expect(text("privacy_short")).toBe(
			"Speeedy reads your documents on your device. Nothing you read leaves it unless you turn on a feature that needs our servers, and we ask first. No ad trackers, no sale of your data, no account to read.",
		);
	});

	it("names the controller and the contact", () => {
		expect(privacy).toContain("SamDev LLC");
		expect(text("legal_contact_email")).toBe("privacy@speeedy.app");
		expect(text("privacy_controller_before")).toMatch(/write to$/);
	});

	it("says PostHog is in the US and never puts analytics in the EU", () => {
		const analytics = joined("privacy_analytics");
		expect(analytics).toMatch(/PostHog/);
		expect(text("privacy_proc_posthog_where")).toMatch(/\bUS\b|United States/);
		for (const [key, value] of copyOf("privacy")) {
			if (/posthog|analytics/i.test(key) || /PostHog/.test(value)) {
				expect(value, key).not.toMatch(/PostHog[^.]*\bin the EU\b/);
				expect(value, key).not.toMatch(/\bEU\b[^.]*PostHog/);
			}
		}
	});

	it("sends feedback and survey answers to PostHog, not D1 (ticket 43)", () => {
		const analytics = joined("privacy_analytics");
		expect(analytics).toMatch(/feedback/i);
		expect(analytics).toMatch(/survey/i);
		const cloudflare = text("privacy_proc_cloudflare_data");
		expect(cloudflare).not.toMatch(/feedback/i);
		const posthog = text("privacy_proc_posthog_data");
		expect(posthog).toMatch(/feedback/i);
		expect(posthog).toMatch(/survey/i);
		const feedbackRow = RETENTION_ROWS.find((row) => row === "feedback");
		expect(feedbackRow).toBeDefined();
		expect(text("privacy_keep_feedback_kept")).toMatch(/PostHog/);
		expect(text("privacy_keep_feedback_kept")).not.toMatch(/12 months/);
	});

	it("links the analytics section to the published event list", () => {
		expect(text("privacy_analytics_events_link")).toBeTruthy();
	});

	it("says what the extension does and that it collects nothing", () => {
		const extension = joined("privacy_extension");
		expect(extension).toMatch(/collects nothing/i);
		expect(extension).toMatch(/no sign-in/i);
		expect(extension).toMatch(/title and address/i);
		expect(extension).toMatch(/on (your|this) device/i);
	});

	it("covers the Android app and links the deletion page", () => {
		expect(text("privacy_play_delete_before")).toMatch(/Delete your Account/);
		expect(PLAY_ROWS.length).toBeGreaterThanOrEqual(5);
	});

	it("keeps the rights and the 30-day answer", () => {
		const rights = joined("privacy_rights");
		expect(rights).toContain("Download my data");
		expect(rights).toContain("/account/delete");
		expect(rights).toMatch(/30 days/);
	});
});

describe("the processor table", () => {
	it("has exactly one row per processor, with no duplicates", () => {
		const ids = PROCESSORS.map((p) => p.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(ids.sort()).toEqual([
			"buttondown",
			"cloudflare",
			"doubleword",
			"modal",
			"openrouter",
			"polar",
			"posthog",
		]);
	});

	it("has no row for Stripe: it is Polar's payment processor and the fallback is off", () => {
		expect(PROCESSORS.map((p) => p.name.toLowerCase())).not.toContain("stripe");
		expect(text("privacy_proc_polar_data")).toMatch(/Stripe/);
	});

	it("gives every row a why, what it handles and where", () => {
		for (const processor of PROCESSORS) {
			for (const part of ["why", "data", "where"]) {
				expect(text(`privacy_proc_${processor.id}_${part}`)).toBeTruthy();
			}
		}
		const ids = new Set(PROCESSORS.map((p) => p.id));
		for (const [key] of copyOf("privacy_proc")) {
			const id = key.split("_")[2] ?? "";
			if (["title", "intro", "caption"].includes(id)) continue;
			expect(ids.has(id as never), key).toBe(true);
		}
	});

	it("names every processor the code and config actually use", () => {
		for (const processor of PROCESSORS) {
			expect(processor.evidence.length, processor.id).toBeGreaterThan(0);
			for (const proof of processor.evidence) {
				expect(read(proof.file), `${processor.id}: ${proof.file}`).toContain(
					proof.includes,
				);
			}
		}
	});

	it("names every company that may run the Quiz me AI model, and leaves Inceptron and Catch me up out", () => {
		const names: Record<(typeof AI_HOSTS)[number], string> = {
			doubleword: "Doubleword",
		};
		const rows = PROCESSORS.map((p) => p.name);
		expect(AI_HOSTS).toEqual(["doubleword"]);
		for (const host of AI_HOSTS) {
			expect(rows).toContain(names[host]);
			expect(text("privacy_ai_text")).toContain(names[host]);
		}
		for (const [key, value] of legalCopy()) {
			expect(value, key).not.toMatch(/inceptron/i);
			expect(value, key).not.toMatch(/catch me up/i);
			expect(value, key).not.toMatch(/google cloud/i);
		}
	});

	it("has a row for every third-party service the code and config reach", () => {
		const SERVICE_TO_ROW: Record<string, string> = {
			"posthog.com": "posthog",
			posthog: "posthog",
			"buttondown.com": "buttondown",
			buttondown: "buttondown",
			"polar.sh": "polar",
			"stripe.com": "polar",
			"modal.run": "modal",
			"modal.com": "modal",
			"cloudflare.com": "cloudflare",
			"cloudflareinsights.com": "cloudflare",
			"challenges.cloudflare.com": "cloudflare",
		};
		const NOT_ALLOWED = [
			"umami",
			"google-analytics",
			"googletagmanager",
			"sentry",
			"hotjar",
			"mixpanel",
			"plausible",
			"amplitude",
			"segment.com",
			"fullstory",
			"mailchimp",
			"intercom",
		];
		const files = [
			"worker/wrangler.jsonc",
			"app/package.json",
			"worker/package.json",
			"app/src/app.html",
			"app/static/_headers",
			"extension/src/manifest.ts",
		];
		const rows = new Set(PROCESSORS.map((p) => p.id as string));
		for (const file of files) {
			const body = read(file).toLowerCase();
			for (const name of NOT_ALLOWED) {
				expect(body, `${file} reaches ${name}`).not.toContain(name);
			}
			for (const [needle, row] of Object.entries(SERVICE_TO_ROW)) {
				if (body.includes(needle)) {
					expect(rows.has(row), `${file} reaches ${needle}`).toBe(true);
				}
			}
		}
	});
});

describe("the tables have a message behind every cell", () => {
	it("retention: a data cell and a kept cell per row", () => {
		expect(RETENTION_ROWS.length).toBeGreaterThanOrEqual(9);
		for (const id of RETENTION_ROWS) {
			expect(text(`privacy_keep_${id}_data`)).toBeTruthy();
			expect(text(`privacy_keep_${id}_kept`)).toBeTruthy();
		}
		const ids = new Set<string>(RETENTION_ROWS);
		for (const [key] of copyOf("privacy_keep")) {
			const id = key.replace(/^privacy_keep_/, "").replace(/_(data|kept)$/, "");
			if (["title", "caption", "col"].some((p) => id.startsWith(p))) continue;
			expect(ids.has(id), key).toBe(true);
		}
	});

	it("keeps the drafted retention periods", () => {
		expect(text("privacy_keep_codes_kept")).toMatch(/10 minutes/);
		expect(text("privacy_keep_sessions_kept")).toMatch(/1 year/);
		expect(text("privacy_keep_unpaid_data")).toMatch(
			/never had Plus and never used AI/,
		);
		expect(text("privacy_keep_unpaid_kept")).toMatch(
			/7 days, then deleted once any open checkout clears/,
		);
		expect(text("privacy_keep_free_kept")).toMatch(/12 months/);
		expect(text("privacy_keep_ended_data")).toMatch(/Plus trial/);
		expect(text("privacy_keep_ended_kept")).toMatch(/30 days/);
		expect(text("privacy_keep_ended_kept")).toMatch(/Account stays as a free/);
		expect(RETENTION_ROWS).toContain("ai_permission");
		expect(text("privacy_keep_ai_permission_data")).toMatch(/notice version/i);
	});

	it("names what sign-in and checkout keep (ticket 99)", () => {
		expect(text("privacy_keep_sessions_data")).toBe("Sign-ins");
		// The per-address code limits: a keyed hash of the address and its recent send times.
		expect(text("privacy_keep_limits_data")).toMatch(/hash/i);
		expect(text("privacy_keep_limits_kept")).toMatch(/a day/);
		// The date the 18+ box was ticked, which buying Plus needs.
		expect(text("privacy_keep_adult_data")).toMatch(/18/);
		expect(text("privacy_keep_adult_kept")).toMatch(/Account/);
	});

	it("names the old address an email change keeps for its undo link (issue 104)", () => {
		expect(RETENTION_ROWS).toContain("revert");
		expect(text("privacy_keep_revert_data")).toMatch(/old email address/i);
		expect(text("privacy_keep_revert_kept")).toMatch(/7 days/);
	});

	it("names the billing alerts kept for the owner (issue 108)", () => {
		expect(RETENTION_ROWS).toContain("alerts");
		expect(text("privacy_keep_alerts_data")).toMatch(/no email/i);
		expect(text("privacy_keep_alerts_kept")).toMatch(/Account is deleted/i);
	});

	it("says which cookies sign-in brings (ticket 99)", () => {
		const signIn = text("privacy_account_sign_in");
		expect(signIn).toContain("the only cookie Speeedy itself sets");
		// The sign-in page loads Cloudflare's challenge, which may set its own.
		expect(signIn).toMatch(/Cloudflare/);
		expect(signIn).toMatch(/challenge/i);
	});

	it("Data safety: a category cell and a declared cell per row", () => {
		for (const id of PLAY_ROWS) {
			expect(text(`privacy_play_${id}_category`)).toBeTruthy();
			expect(text(`privacy_play_${id}_declared`)).toBeTruthy();
		}
	});
});

describe("the terms follow the ticket 56 draft", () => {
	const terms = joined("terms");

	it("states the Free Pledge in its own section", () => {
		expect(text("terms_pledge_text")).toBe(
			"Every feature that is or has been free in Speeedy 2.0 stays free. We may remove a feature, but we will never put it behind payment. You never need an account to read. We never show third-party ads. We may show small promotions for our own projects, never while you're reading. Plus turns them off. New features may be part of Plus.",
		);
		expect(joined("terms_pledge")).not.toMatch(/with notice/i);
	});

	it("puts the Free Pledge and the consent rule outside the change clause", () => {
		expect(text("terms_pledge_outside")).toMatch(
			/outside the clause that lets these Terms change/,
		);
		const changes = joined("terms_changes");
		expect(changes).not.toMatch(/Free Pledge/);
		expect(changes).toMatch(/30 days/);
		expect(changes).toMatch(/email/i);
	});

	it("keeps the consent rule: nothing that sends text to our servers is on by default", () => {
		const consent = joined("terms_consent");
		expect(consent).toMatch(/ever on by default/);
		expect(consent).toMatch(/asks before it starts/);
	});

	it("takes its figures from the plan data, not from typed numbers", () => {
		const figures = plusFigures();
		expect(figures).toEqual({
			monthly: "$6",
			annual: "$60",
			launch: "$40",
			launchEnds: "16 January 2027, 23:59 UTC",
			hours: "20",
			quizzes: "300",
			freeQuizzes: "3",
			sync: "1 GB",
		});
		const plus = joined("terms_plus");
		for (const placeholder of [
			"monthly",
			"annual",
			"launch",
			"launchEnds",
			"hours",
			"quizzes",
			"freeQuizzes",
		]) {
			expect(plus).toContain(`{${placeholder}}`);
		}
		expect(plus).not.toMatch(/\$\d/);
		expect(plus).not.toMatch(/\b20 hours\b/);
	});

	it("dates the launch offer from the moment checkout ends it, and names its time zone (ticket 136)", () => {
		const price = text("terms_plus_price");
		expect(price).toContain(
			"{launch} first-year offer until {launchEnds} for an Account that has never had Plus.",
		);
		expect(price).not.toMatch(/announce day/);
		expect(plusFigures().launchEnds).toMatch(/UTC$/);
	});

	it("says the free and Plus AI limits, the Free Pledge sentence for Quiz me, and the accuracy line (tickets 119, 159, 160)", () => {
		expect(text("terms_pledge_ai")).toMatch(/stays free/);
		expect(text("terms_pledge_ai")).toMatch(/\{freeQuizzes\}/);
		expect(text("terms_pledge_ai")).toMatch(/may change/);
		expect(text("terms_pledge_ai")).toMatch(/pause until next month/);
		expect(text("terms_plus_ai")).toMatch(/\{freeQuizzes\}/);
		expect(text("terms_plus_ai")).toMatch(/\{quizzes\} quizzes a month/);
		expect(text("terms_plus_ai")).toMatch(/no daily limit/);
		expect(text("terms_plus_ai")).toMatch(/pause until next month/);
		expect(text("terms_plus_ai")).toContain(
			"AI isn't always accurate. Double-check anything important.",
		);
		expect(text("terms_plus_ai")).not.toMatch(/Catch me up/i);
		expect(text("terms_reading_text")).toMatch(/OpenRouter/);
		expect(text("terms_reading_text")).toMatch(/Doubleword/);
		expect(text("terms_reading_text")).toContain(
			"Only send text you're allowed to share",
		);
		// Privacy Policy tells only what is true: no "EU only", no "nothing is kept".
		const privacyAi = text("privacy_ai_text");
		expect(privacyAi).not.toMatch(/none of them keeps/i);
		expect(privacyAi).toMatch(/flagged material/i);
		expect(privacyAi).toMatch(/outside Europe/i);
		expect(privacyAi).toMatch(/small sample of prompts/i);
		expect(privacyAi).toMatch(/categories anonymously/i);
		expect(privacyAi).toMatch(
			/first scored try at a quiz, when your reading speed is known/i,
		);
	});

	it("keeps /plus, the Terms, Privacy Policy, Android Data safety and /swiftread-alternative aligned on free AI uses (ticket 159)", () => {
		expect(text("privacy_ai_text")).toMatch(/\{freeQuizzes\}/);
		expect(text("privacy_ai_text")).toMatch(/\{quizzes\}/);
		expect(text("privacy_ai_text")).toMatch(/pause until next month/);
		expect(text("privacy_ai_text")).toMatch(/IP address/);
		expect(text("privacy_play_email_declared")).toMatch(/free Account/i);
		expect(text("privacy_play_content_declared")).toMatch(/free Account/i);
		expect(text("plus_free_quiz")).toMatch(/\{freeQuizzes\}/);
		expect(text("plus_free_quiz")).toMatch(/pause until next month/);
		expect(text("plus_quiz_text")).toMatch(/\{freeQuizzes\}/);
		expect(text("plus_quiz_text")).toMatch(/\{quizzes\}/);
		expect(text("plus_quiz_text")).toMatch(/no daily limit/);
		expect(text("plus_quiz_text")).toMatch(/pause until next month/);
		for (const key of [
			"plus_quiz_text",
			"plus_quiz_short",
			"plus_free_quiz",
			"swiftread_free_quiz",
			"swiftread_free_plus_quiz",
		]) {
			expect(text(key), key).not.toMatch(/Catch me up/i);
		}
	});

	it("keeps the 14-day refund, 18+ for Accounts, Delaware law and the controller", () => {
		expect(joined("terms_plus")).toMatch(/14 days/);
		expect(joined("terms_accounts")).toMatch(/18 or older/);
		expect(joined("terms_law")).toMatch(/Delaware/);
		expect(joined("terms_law")).toMatch(/consumer protections/);
		expect(terms).toContain("SamDev LLC");
		expect(text("legal_contact_email")).toBe("privacy@speeedy.app");
		expect(text("terms_who_before")).toMatch(/Write to$/);
	});

	it("says the free app has no age limit because it collects nothing about you", () => {
		expect(joined("terms_accounts")).toMatch(/no age limit/);
		expect(joined("terms_accounts")).toMatch(/12 months/);
		expect(joined("terms_accounts")).toMatch(/once any open checkout clears/);
		expect(joined("terms_accounts")).toMatch(/Account stays as a free/);
	});

	it("does not mention the Stripe Payment Link or a waitlist", () => {
		expect(terms).not.toMatch(/payment link|waitlist/i);
	});
});

describe("the published event list is generated from the registry", () => {
	const doc = publishedEventList();

	it("has one section per registered event, then the $exception shape", () => {
		expect(doc.events.map((e) => e.name)).toEqual([
			...Object.keys(EVENTS),
			"$exception",
		]);
	});

	it("lists every property of every registered event, with its required flag", () => {
		for (const row of eventList(EVENTS)) {
			const section = doc.events.find((e) => e.name === row.name);
			expect(section, row.name).toBeDefined();
			expect(
				section?.props.map((p) => [p.name, p.required]),
				row.name,
			).toEqual(row.props.map((p) => [p.name, !p.optional]));
		}
	});

	it("includes every route the pageview may carry, the event list's own among them", () => {
		const pageview = doc.events.find((e) => e.name === "$pageview");
		const route = pageview?.props.find((p) => p.name === "route");
		expect(route?.value).toContain("`/privacy/events`");
		expect(route?.value).toContain("`/privacy`");
		expect(route?.value).toContain("`/terms`");
	});

	it("is the same text as the committed generated/events.md, so a drift fails here", () => {
		expect(renderEventListMarkdown(EVENTS)).toBe(
			read("packages/contracts/generated/events.md"),
		);
	});

	it("is built from the registry, never typed into the page", () => {
		const page = read("app/src/routes/privacy/events/+page.svelte");
		for (const name of Object.keys(EVENTS)) {
			expect(page, name).not.toContain(name);
		}
		expect(page).toContain("publishedEventList");
		const messagesBlock = joined("events");
		for (const name of Object.keys(EVENTS)) {
			expect(messagesBlock, name).not.toContain(name);
		}
	});

	it("parses a small document the same way", () => {
		const parsed = eventListDocument(
			[
				"<!-- generated -->",
				"",
				"# Title",
				"",
				"Intro text.",
				"",
				"## `a_event`",
				"",
				"Does `a` thing.",
				"",
				"Sent by: the app. Schema version 1.",
				"",
				"| Property | Value | Required |",
				"| --- | --- | --- |",
				"| `x` | one of `p`, `q` | yes |",
				"| `y` | yes or no | no |",
				"",
				"## `b_event`",
				"",
				"No properties.",
				"",
			].join("\n"),
		);
		expect(parsed.intro).toEqual(["Intro text."]);
		expect(parsed.events.map((e) => e.name)).toEqual(["a_event", "b_event"]);
		expect(parsed.events[0]?.props).toEqual([
			{ name: "x", value: "one of `p`, `q`", required: true },
			{ name: "y", value: "yes or no", required: false },
		]);
		expect(parsed.events[0]?.paragraphs).toEqual([
			"Does `a` thing.",
			"Sent by: the app. Schema version 1.",
		]);
		expect(parsed.events[1]?.props).toEqual([]);
	});

	it("splits inline code from plain text", () => {
		expect(inlineParts("one of `a`, `b`")).toEqual([
			{ text: "one of ", code: false },
			{ text: "a", code: true },
			{ text: ", ", code: false },
			{ text: "b", code: true },
		]);
		expect(inlineParts("plain")).toEqual([{ text: "plain", code: false }]);
	});
});

describe("the launch and Plus editions (ticket 95)", () => {
	const PLUS_ONLY_SECTIONS = ["sync", "voices", "ai", "payments"];

	it("leaves the Plus-only privacy sections and processors out of the launch edition", () => {
		const launch = legalEdition(false);
		for (const id of PLUS_ONLY_SECTIONS)
			expect(launch.privacySections, id).not.toContain(id);
		expect(launch.processors.map((p) => p.id)).toEqual([
			"cloudflare",
			"posthog",
			"buttondown",
		]);
	});

	it("keeps every section and processor in the Plus edition", () => {
		const plus = legalEdition(true);
		for (const id of PLUS_ONLY_SECTIONS)
			expect(plus.privacySections, id).toContain(id);
		expect(plus.processors).toEqual(PROCESSORS);
	});

	it("keeps only the free app's rows in the launch retention and Data safety tables", () => {
		const launch = legalEdition(false);
		expect(launch.retentionRows).toEqual([
			"codes",
			"sessions",
			"limits",
			"revert",
			"unpaid",
			"feedback",
			"newsletter",
			"analytics",
		]);
		expect(launch.playRows).toEqual(["activity", "crash", "none"]);
		const plus = legalEdition(true);
		expect(plus.retentionRows).toEqual(RETENTION_ROWS);
		expect(plus.playRows).toEqual(PLAY_ROWS);
	});

	it("swaps in a launch version of each paragraph that describes Plus as live", () => {
		const launch = legalEdition(false);
		const plus = legalEdition(true);
		expect(launch.varied.length).toBeGreaterThan(0);
		for (const base of launch.varied) {
			expect(plus.key(base), base).toBe(base);
			expect(launch.key(base), base).toBe(`${base}_launch`);
			const value = text(`${base}_launch`);
			expect(value, base).not.toMatch(
				/Modal|Polar|Stripe|\bSync\b|\/account|Plus feature|Download my data/i,
			);
		}
		expect(launch.key("privacy_lead")).toBe("privacy_lead");
		expect(launch.key("privacy_proc_posthog_data")).toBe(
			"privacy_proc_posthog_data",
		);
		for (const base of ["privacy_description", "terms_description"]) {
			expect(launch.varied).toContain(base);
			expect(text(`${base}_launch`).length).toBeLessThanOrEqual(155);
		}
	});

	it("links the account pages only once Plus is on sale", () => {
		expect(legalEdition(false).accountLinks).toBe(false);
		expect(legalEdition(true).accountLinks).toBe(true);
	});

	it("drops the Terms sections that only Accounts and Plus need from the launch edition", () => {
		expect(legalEdition(false).termsSections).toEqual([
			"who",
			"free-pledge",
			"consent",
			"reading",
			"plus",
			"changes",
			"rules",
			"law",
		]);
		expect(legalEdition(true).termsSections).toEqual([
			"who",
			"free-pledge",
			"consent",
			"reading",
			"plus",
			"servers",
			"accounts",
			"changes",
			"ending",
			"rules",
			"law",
		]);
	});

	it("marks Plus as coming, with its price from the plan data and checkout opening soon", () => {
		const coming = joined("terms_plus_coming");
		expect(coming).toContain("{annual}");
		expect(coming).toContain("{monthly}");
		expect(coming).not.toMatch(/\$\d/);
		expect(coming).toMatch(/Checkout opens soon/);
		expect(coming).toMatch(/18 or over/);
		expect(coming).toMatch(/no age limit/);
		expect(joined("privacy_plus")).toMatch(/Sync/);
		expect(joined("privacy_plus")).toMatch(/server voices/);
		// Sign-in runs from launch (issue 102), so it is not among what Plus will add.
		expect(joined("privacy_plus")).not.toMatch(/sign-in/);
	});

	it("describes sign-in and its challenge in both editions, since sign-in runs from launch (issue 102)", () => {
		for (const edition of [legalEdition(false), legalEdition(true)]) {
			expect(edition.privacySections).toContain("account");
			expect(text(edition.key("privacy_account_sign_in"))).toMatch(/Turnstile/);
			const cloudflare = text(edition.key("privacy_proc_cloudflare_data"));
			expect(cloudflare).toMatch(/sign-in emails/);
			expect(cloudflare).toMatch(/Turnstile/);
			expect(text(edition.key("privacy_analytics_lead"))).toMatch(
				/unless you sign in/,
			);
			for (const row of ["codes", "sessions", "limits", "unpaid"] as const)
				expect(edition.retentionRows, row).toContain(row);
		}
	});

	it("keeps Plus status, synced Sessions and the 18+ tick out of the launch edition: none exists before the sale", () => {
		const launch = legalEdition(false);
		expect(launch.retentionRows).not.toContain("adult");
		const collected = text(launch.key("privacy_account_collected"));
		expect(collected).toMatch(/email/);
		expect(collected).not.toMatch(/Plus|sync/i);
	});

	it("shows the Plus edition once Plus is on sale (ticket 71)", () => {
		expect(PLUS_ON_SALE).toBe(true);
	});
});

describe("Custom Themes in Sync (ticket 98)", () => {
	it("are named in the Privacy Policy's Sync paragraph and the consent screen's summary", () => {
		expect(text("privacy_sync_text")).toContain("Custom Themes");
		expect(text("sync_consent_lead")).toContain("Custom Themes");
	});
});

describe("typing places in Sync (ticket 124)", () => {
	it("are named in the Privacy Policy's Sync paragraph and the consent screen's summary", () => {
		expect(text("privacy_sync_text")).toContain("typing place");
		expect(text("sync_consent_lead")).toContain("typing place");
		expect(text("privacy_sync_consent_lead")).toContain("typing place");
	});
});

describe("the Sync consent screen and the Privacy Policy", () => {
	it("say the same thing word for word, where the policy quotes the screen", () => {
		const pairs = [
			["sync_consent_title", "privacy_sync_consent_head"],
			["sync_consent_lead", "privacy_sync_consent_lead"],
			["sync_consent_server", "privacy_sync_consent_stored"],
			["sync_consent_files", "privacy_sync_consent_files"],
			["sync_consent_history", "privacy_sync_consent_history"],
			["sync_consent_turn_off", "privacy_sync_consent_off"],
		] as const;
		for (const [screen, policy] of pairs)
			expect(text(policy), policy).toBe(text(screen));
		expect(text("privacy_sync_consent_device")).toBe(
			text("sync_consent_device_only").replace("{size}", "{sync}"),
		);
	});
});
