/**
 * Which version of the Privacy Policy and Terms the site shows. Until Plus goes on sale
 * (ticket 71) the pages describe the free app and sign-in, which runs from launch (issue
 * 102), and mark Plus as coming; the Plus version is kept here, ready, so switching
 * `PLUS_ON_SALE` is the only change at the Plus gate.
 */

import {
	PLAY_ROWS,
	PROCESSORS,
	type Processor,
	RETENTION_ROWS,
} from "./tables.ts";

type RetentionRow = (typeof RETENTION_ROWS)[number];
type PlayRow = (typeof PLAY_ROWS)[number];

const PLUS_ONLY_PROCESSORS = new Set([
	"modal",
	"polar",
	"openrouter",
	"doubleword",
	"inceptron",
	"google",
]);
/**
 * Data that exists only once Plus or free AI uses are live. Sign-in's codes, sessions and
 * limits, an email change's undo link, and an unused Account exist from launch.
 */
const PLUS_ONLY_RETENTION = new Set<RetentionRow>([
	"adult",
	"free",
	"ended",
	"deleted",
	"payments",
	"alerts",
	"ai",
]);
/** Declared only once the Android app has sign-in and Sync (ticket 96). */
const PLUS_ONLY_PLAY = new Set<PlayRow>(["email", "content"]);

const PRIVACY_SECTIONS_PLUS = [
	"controller",
	"reading",
	"account",
	"sync",
	"voices",
	"ai",
	"analytics",
	"newsletter",
	"payments",
	"companies",
	"keep",
	"rights",
	"play",
	"extension",
] as const;

const PRIVACY_SECTIONS_LAUNCH = [
	"controller",
	"reading",
	"account",
	"analytics",
	"newsletter",
	"plus",
	"companies",
	"keep",
	"rights",
	"play",
	"extension",
] as const;

/**
 * Paragraphs whose launch text differs: each has a `<key>_launch` message that the launch
 * edition shows in its place.
 */
const VARIED = [
	"privacy_description",
	"privacy_short",
	"privacy_account_collected",
	"privacy_proc_cloudflare_why",
	"privacy_proc_cloudflare_data",
	"privacy_proc_cloudflare_where",
	"privacy_rights_write_after",
	"privacy_play_shared",
	"terms_description",
	"terms_lead",
	"terms_changes_text",
] as const;

export type VariedKey = (typeof VARIED)[number];

const TERMS_SECTIONS_PLUS = [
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
] as const;

export type TermsSection = (typeof TERMS_SECTIONS_PLUS)[number];

/** Sections about running Plus on our servers, Accounts and shutting Plus down. */
const PLUS_ONLY_TERMS = new Set<TermsSection>([
	"servers",
	"accounts",
	"ending",
]);

export type PrivacySection =
	| (typeof PRIVACY_SECTIONS_PLUS)[number]
	| (typeof PRIVACY_SECTIONS_LAUNCH)[number];

export interface LegalEdition {
	/** The Privacy Policy's sections after the short version, in page order. */
	privacySections: readonly PrivacySection[];
	/** The Terms' sections, in page order. In the launch edition `plus` says Plus is coming. */
	termsSections: readonly TermsSection[];
	/** The rows of the processor table. */
	processors: readonly Processor[];
	/** The rows of the retention table. */
	retentionRows: readonly RetentionRow[];
	/** The rows of the Android app's Data safety table. */
	playRows: readonly PlayRow[];
	/** The paragraphs that have a launch version. */
	varied: readonly VariedKey[];
	/** The message key this edition shows in place of `base`: its launch version, if it has one. */
	key(base: string): string;
	/** Whether the pages offer "Download my data" and link the account-deletion page. */
	accountLinks: boolean;
}

export function legalEdition(plusOnSale: boolean): LegalEdition {
	if (plusOnSale)
		return {
			privacySections: PRIVACY_SECTIONS_PLUS,
			termsSections: TERMS_SECTIONS_PLUS,
			processors: PROCESSORS,
			retentionRows: RETENTION_ROWS,
			playRows: PLAY_ROWS,
			varied: VARIED,
			key: (base) => base,
			accountLinks: true,
		};
	return {
		privacySections: PRIVACY_SECTIONS_LAUNCH,
		termsSections: TERMS_SECTIONS_PLUS.filter((t) => !PLUS_ONLY_TERMS.has(t)),
		processors: PROCESSORS.filter((p) => !PLUS_ONLY_PROCESSORS.has(p.id)),
		retentionRows: RETENTION_ROWS.filter((r) => !PLUS_ONLY_RETENTION.has(r)),
		playRows: PLAY_ROWS.filter((r) => !PLUS_ONLY_PLAY.has(r)),
		varied: VARIED,
		key: (base) =>
			(VARIED as readonly string[]).includes(base) ? `${base}_launch` : base,
		accountLinks: false,
	};
}
