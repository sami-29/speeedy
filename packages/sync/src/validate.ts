import { isSessionLanguage, isTextSpeedPair } from "@speeedy/contracts";
import { SyncError } from "./errors.ts";
import { claimsSetting, isSettingTime, isSettingValue } from "./settings.ts";
import type { Push } from "./types.ts";

/**
 * The server's guard on a push: every record in it must be one the merge can interpret,
 * or the whole push is refused. Extra fields are allowed (the Library's records carry their
 * own) and are dropped where the merge copies a record.
 */

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A time or a count: a finite number, 0 or more. */
const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

const isIndex = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) >= 0;

const isString = (value: unknown): value is string => typeof value === "string";

/**
 * Whether a push could carry this document. A device leaves any other out of its pass, so one
 * bad record never stops the rest.
 */
export const isPushableDocument = (doc: unknown): boolean =>
	isRecord(doc) &&
	isString(doc.id) &&
	isString(doc.contentHash) &&
	isString(doc.language) &&
	isString(doc.title) &&
	isCount(doc.titleChangedAt) &&
	(doc.languageOverride === null || isString(doc.languageOverride)) &&
	isCount(doc.languageOverrideChangedAt) &&
	isRecord(doc.position) &&
	isIndex(doc.position.block) &&
	isIndex(doc.position.offset) &&
	isCount(doc.progress) &&
	doc.progress <= 1 &&
	isCount(doc.positionChangedAt) &&
	// Both left out by an app from before Text Speeds: the merge keeps the speed held.
	isTextSpeedPair(doc.wpm, doc.wpmChangedAt);

const isTombstone = (each: unknown) =>
	isRecord(each) &&
	isString(each.id) &&
	isString(each.contentHash) &&
	isCount(each.deletedAt);

const isSession = (each: unknown) =>
	isRecord(each) &&
	isString(each.id) &&
	(each.documentId === null || isString(each.documentId)) &&
	isString(each.date) &&
	isCount(each.startedAt) &&
	isCount(each.activeMs) &&
	isCount(each.wordsRead) &&
	isCount(each.wpm) &&
	(each.finished === undefined || each.finished === true) &&
	(each.language === undefined || isSessionLanguage(each.language)) &&
	(each.languageChangedAt === undefined || isCount(each.languageChangedAt));

/**
 * Whether a push could carry `entry` under `key`: a setting time, and a value of its kind when
 * the key claims to be a setting that syncs. A device leaves any other out of its pass, and a
 * restore skips it, so one bad row never stops the rest (security review of ticket 98, M3).
 */
export const isPushableSetting = (key: string, entry: unknown): boolean =>
	isRecord(entry) &&
	isSettingTime(entry.changedAt) &&
	(!claimsSetting(key) || isSettingValue(key, entry.value));

const isGoalChange = (each: unknown) =>
	isRecord(each) &&
	isString(each.id) &&
	isCount(each.minutes) &&
	isString(each.effectiveDate) &&
	isCount(each.changedAt);

const isTrainingResult = (each: unknown) =>
	isRecord(each) &&
	isString(each.id) &&
	isString(each.kind) &&
	isCount(each.completedAt) &&
	isRecord(each.scores) &&
	Object.values(each.scores).every(
		(score) => typeof score === "number" && Number.isFinite(score),
	);

const every = (list: unknown, check: (each: unknown) => boolean) =>
	Array.isArray(list) && list.every(check);

/** Throws `invalid-argument` unless every record in `push` can be merged. */
export function checkPush(push: unknown): asserts push is Push {
	const valid =
		isRecord(push) &&
		every(push.documents, isPushableDocument) &&
		every(push.uploads, isString) &&
		every(push.tombstones, isTombstone) &&
		every(push.sessions, isSession) &&
		isRecord(push.settings) &&
		Object.entries(push.settings).every(([key, entry]) =>
			isPushableSetting(key, entry),
		) &&
		every(push.dailyGoalChanges, isGoalChange) &&
		every(push.trainingResults, isTrainingResult);
	if (!valid) {
		throw new SyncError(
			"invalid-argument",
			"The push holds a record that is not one.",
		);
	}
}
