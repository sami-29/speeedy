/**
 * A document's typing place (Retype) as the app, the backup file and the Worker all check
 * it. Each document has its own synced setting, keyed by its content hash: the place while
 * typed, or the deleted marker once deleted. A delete is a change like any other, so saving
 * a place for the same text later wins over it.
 */

export const RETYPE_PLACE_KEY_PREFIX = "retypePlace:";

/** A structural SHA-256 content hash: lowercase hex, 64 characters. */
const CONTENT_HASH = /^[0-9a-f]{64}$/;

export const isContentHash = (value: unknown): value is string =>
	typeof value === "string" && CONTENT_HASH.test(value);

export const retypePlaceKey = (contentHash: string) =>
	`${RETYPE_PLACE_KEY_PREFIX}${contentHash}`;

/** The content hash a setting key names, or undefined when it is not a valid typing place key. */
export function retypePlaceHashOf(key: string): string | undefined {
	if (!key.startsWith(RETYPE_PLACE_KEY_PREFIX)) return undefined;
	const hash = key.slice(RETYPE_PLACE_KEY_PREFIX.length);
	return isContentHash(hash) ? hash : undefined;
}

/** Where typing continues: the start of the next word after the last finished one. */
export type RetypePlace = {
	/** UTF-16 offset in the target text. */
	offset: number;
	/** How many whole words lie before `offset`. */
	finishedWords: number;
};

/** What a deleted typing place holds, so the delete reaches every device and can be beaten. */
export const DELETED_RETYPE_PLACE = Object.freeze({ deleted: true as const });
export type DeletedRetypePlace = typeof DELETED_RETYPE_PLACE;

/**
 * Plain data with exactly these own keys: `required` all present, nothing beyond `optional`.
 * Every own key counts, hidden or symbol, and none may be a getter.
 */
function exactly(
	value: unknown,
	required: readonly string[],
): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return false;
	const keys = Reflect.ownKeys(value);
	return (
		keys.length === required.length &&
		required.every((key) => keys.includes(key)) &&
		keys.every(
			(key) =>
				typeof key === "string" &&
				required.includes(key) &&
				"value" in (Object.getOwnPropertyDescriptor(value, key) ?? {}),
		)
	);
}

const isNonNegativeInteger = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function isRetypePlace(value: unknown): value is RetypePlace {
	return (
		exactly(value, ["offset", "finishedWords"]) &&
		isNonNegativeInteger(value.offset) &&
		isNonNegativeInteger(value.finishedWords)
	);
}

export function isDeletedRetypePlace(
	value: unknown,
): value is DeletedRetypePlace {
	return exactly(value, ["deleted"]) && value.deleted === true;
}

/** Whether `value` is one a typing place setting can hold. */
export const isRetypePlaceValue = (
	value: unknown,
): value is RetypePlace | DeletedRetypePlace =>
	isRetypePlace(value) || isDeletedRetypePlace(value);
