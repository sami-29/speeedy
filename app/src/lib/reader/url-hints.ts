import type { ModeId } from "./modes.ts";
import type { ReaderSettings } from "./settings.ts";
import { clampWpm } from "./wpm.ts";

/** The Reading Modes a `?mode=` hint can name. */
export const URL_HINT_MODES = ["rsvp", "pacer", "ticker", "listen"] as const;

/** The Visit-only hints a `/reader` or Share Link URL can carry. */
export type UrlHints = {
	settings: Partial<Pick<ReaderSettings, "wpm" | "punctuationPauses">>;
	mode?: ModeId;
};

/** A setting key a URL hint can override for the current Visit. */
export type UrlHintKey = keyof UrlHints["settings"];

export const NO_URL_HINTS: UrlHints = { settings: {} };

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * Reads `?wpm`, `?mode` and `?steady=1` from a search string or params. Valid values are
 * kept (WPM within the reader's range, a known Reading Mode, `steady=1` for steady
 * pacing); malformed or unknown values are ignored.
 */
export function parseUrlHints(search: string | URLSearchParams): UrlHints {
	const params =
		search instanceof URLSearchParams ? search : new URLSearchParams(search);
	const settings: UrlHints["settings"] = {};

	const rawWpm = params.get("wpm")?.trim();
	if (rawWpm && NUMBER.test(rawWpm)) {
		const wpm = Number(rawWpm);
		if (Number.isFinite(wpm)) settings.wpm = clampWpm(wpm);
	}

	const hints: UrlHints = { settings };
	const mode = params.get("mode");
	if (mode && (URL_HINT_MODES as readonly string[]).includes(mode)) {
		hints.mode = mode as ModeId;
	}
	if (params.get("steady") === "1") settings.punctuationPauses = false;
	return hints;
}

/** The setting keys `hints` overrides. */
export function urlHintKeys(hints: UrlHints | undefined): UrlHintKey[] {
	if (!hints) return [];
	return Object.keys(hints.settings) as UrlHintKey[];
}

/** Whether `hints` has any active override. */
export function hasUrlHints(hints: UrlHints | undefined): boolean {
	return urlHintKeys(hints).length > 0 || hints?.mode !== undefined;
}

/** Lays `hints` over `settings` without changing `settings`. */
export function applyUrlHints(
	settings: ReaderSettings,
	hints: UrlHints | undefined,
): ReaderSettings {
	if (!hints) return { ...settings };
	return { ...settings, ...hints.settings };
}

/** Combines two hint sets, with `extra` winning each key it carries. */
export function mergeUrlHints(
	base: UrlHints | undefined,
	extra: UrlHints | undefined,
): UrlHints {
	return {
		settings: { ...base?.settings, ...extra?.settings },
		mode: extra?.mode ?? base?.mode,
	};
}
