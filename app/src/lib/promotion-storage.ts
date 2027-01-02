import { PLUS_LINES, type PlusLine } from "@speeedy/contracts";
import { writable } from "svelte/store";
import {
	deviceStorage,
	isRecord,
	readJson,
	writeJson,
} from "./device-storage.ts";
import type { PlusLineHistory } from "./promotions.ts";

const TIP_KEY = "speeedy.support-dismissed";
const dismissalKey = (id: string) => `speeedy.promotion-dismissed.${id}`;
const plusLineKey = (line: PlusLine) => `speeedy.plus-line.${line}`;
const PREFERENCE_KEY = "speeedy.show-promotions";

type StorageLike = Pick<Storage, "getItem" | "setItem"> | undefined;

// The settings panel can open over an already finished session.
export const showPromotions = writable(
	readJson(deviceStorage(), PREFERENCE_KEY) === true,
);

export function setShowPromotions(value: boolean) {
	showPromotions.set(value);
	writeJson(deviceStorage(), PREFERENCE_KEY, value);
}

export const tipDismissed = () => readJson(deviceStorage(), TIP_KEY) === 1;
export const dismissTip = () => writeJson(deviceStorage(), TIP_KEY, 1);

export const promotionDismissed = (id: string) =>
	readJson(deviceStorage(), dismissalKey(id)) === 1;
export const dismissPromotion = (id: string) =>
	writeJson(deviceStorage(), dismissalKey(id), 1);

const wholeDay = (value: unknown): number | null =>
	typeof value === "number" && Number.isInteger(value) ? value : null;

export function readPlusLineHistory(
	line: PlusLine,
	storage: StorageLike = deviceStorage(),
): PlusLineHistory {
	const raw = readJson(storage, plusLineKey(line));
	if (!isRecord(raw)) return { shownDay: null, closedDay: null };
	return {
		shownDay: wholeDay(raw.shownDay),
		closedDay: wholeDay(raw.closedDay),
	};
}

export function readAllPlusLineHistory(
	storage: StorageLike = deviceStorage(),
): Record<PlusLine, PlusLineHistory> {
	return Object.fromEntries(
		PLUS_LINES.map((line) => [line, readPlusLineHistory(line, storage)]),
	) as Record<PlusLine, PlusLineHistory>;
}

export function recordPlusLineShown(
	line: PlusLine,
	day: number,
	storage: StorageLike = deviceStorage(),
): void {
	if (!Number.isInteger(day)) return;
	const current = readPlusLineHistory(line, storage);
	const shownDay =
		current.shownDay !== null && day <= current.shownDay
			? current.shownDay
			: day;
	if (shownDay === current.shownDay) return;
	writeJson(storage, plusLineKey(line), {
		shownDay,
		closedDay: current.closedDay,
	});
}

export function recordPlusLineClosed(
	line: PlusLine,
	day: number,
	storage: StorageLike = deviceStorage(),
): void {
	if (!Number.isInteger(day)) return;
	const current = readPlusLineHistory(line, storage);
	const shownDay =
		current.shownDay !== null && day <= current.shownDay
			? current.shownDay
			: (current.shownDay ?? day);
	const closedDay =
		current.closedDay !== null && day <= current.closedDay
			? current.closedDay
			: day;
	if (shownDay === current.shownDay && closedDay === current.closedDay) return;
	writeJson(storage, plusLineKey(line), { shownDay, closedDay });
}
