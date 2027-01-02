import type { PlusLine, Surface } from "@speeedy/contracts";
import { localDate } from "@speeedy/engine";

const DAY_MS = 86_400_000;

/** Whole local calendar day number for an instant (timezone-aware, DST-safe). */
export function localDayNumber(epochMs: number, timeZone?: string): number {
	const [year, month, day] = localDate(epochMs, timeZone)
		.split("-")
		.map(Number) as [number, number, number];
	return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

export interface HousePromotion {
	id: string;
	name: string;
	text: string;
	link: `https://${string}`;
}

export const PLUS_LINE_COOLDOWN_DAYS = 7;

export interface PlusLineHistory {
	/** Whole day number when this line was last shown on this device, or null. */
	shownDay: number | null;
	/** Whole day number when this line was last closed on this device, or null. */
	closedDay: number | null;
}

export type SupportChoice =
	| "tip"
	| { kind: "plus-line"; line: PlusLine }
	| HousePromotion
	| null;

export interface SupportState {
	surface: Surface;
	place: "session" | "page";
	plus: boolean | null;
	optedIn: boolean;
	tipDismissed: boolean;
	dismissed: readonly string[];
	promotions: readonly HousePromotion[];
	/** Whole days since any fixed date: the projects take turns, a day each. */
	day: number;
	/** Whether the finished Session was a Listen Session. */
	listen?: boolean;
	/** How many texts in the Library have been read from. */
	readTexts?: number;
	/** Per-line cadence and close history kept on this device. */
	plusLineHistory?: Partial<Record<PlusLine, PlusLineHistory>>;
}

const LIBRARY_SYNC_MIN_READ_TEXTS = 2;

export function canShowPlusLine(
	history: PlusLineHistory | undefined,
	day: number,
): boolean {
	if (!Number.isFinite(day)) return false;
	if (!history) return true;
	const { shownDay, closedDay } = history;
	if (closedDay !== null && day - closedDay < PLUS_LINE_COOLDOWN_DAYS) {
		return false;
	}
	if (
		shownDay !== null &&
		day !== shownDay &&
		day - shownDay < PLUS_LINE_COOLDOWN_DAYS
	) {
		return false;
	}
	return true;
}

function eligiblePlusLine(state: SupportState): PlusLine | null {
	if (state.place === "session" && state.listen) return "listen-voices";
	if (
		state.place === "page" &&
		(state.readTexts ?? 0) >= LIBRARY_SYNC_MIN_READ_TEXTS
	) {
		return "library-sync";
	}
	return null;
}

export function chooseSupport(state: SupportState): SupportChoice {
	if (state.surface === "twa" || state.plus === null) return null;
	if (state.plus && !state.optedIn) return null;
	if (!state.plus) {
		const line = eligiblePlusLine(state);
		if (line && canShowPlusLine(state.plusLineHistory?.[line], state.day)) {
			return { kind: "plus-line", line };
		}
	}
	if (!state.plus && state.place === "session" && !state.tipDismissed)
		return "tip";
	const open = state.promotions.filter(
		({ id }) => !state.dismissed.includes(id),
	);
	return open[state.day % open.length] ?? null;
}
