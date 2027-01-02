import { describe, expect, it } from "vitest";
import {
	DELETED_RETYPE_PLACE,
	isContentHash,
	isDeletedRetypePlace,
	isRetypePlace,
	isRetypePlaceValue,
	RETYPE_PLACE_KEY_PREFIX,
	retypePlaceHashOf,
	retypePlaceKey,
} from "../src/retype-place.ts";

const HASH = "a".repeat(64);

describe("a typing place setting", () => {
	it("is named by the document's content hash", () => {
		expect(isContentHash(HASH)).toBe(true);
		expect(retypePlaceKey(HASH)).toBe(`${RETYPE_PLACE_KEY_PREFIX}${HASH}`);
		expect(retypePlaceHashOf(retypePlaceKey(HASH))).toBe(HASH);
		for (const bad of [
			"",
			"abc",
			"A".repeat(64),
			"a".repeat(63),
			"a".repeat(65),
			"g".repeat(64),
			`${HASH}\n`,
		]) {
			expect(isContentHash(bad), bad).toBe(false);
			expect(retypePlaceHashOf(`${RETYPE_PLACE_KEY_PREFIX}${bad}`), bad).toBe(
				undefined,
			);
		}
		expect(retypePlaceHashOf("customTheme:abc")).toBeUndefined();
		expect(retypePlaceHashOf(RETYPE_PLACE_KEY_PREFIX)).toBeUndefined();
	});

	it("holds a place of two whole non-negative numbers, and nothing more", () => {
		expect(isRetypePlace({ offset: 0, finishedWords: 0 })).toBe(true);
		expect(isRetypePlace({ offset: 1, finishedWords: 2 })).toBe(true);
		expect(isRetypePlace({ offset: 0, finishedWords: 0, extra: 1 })).toBe(
			false,
		);
		expect(isRetypePlace({ offset: 0 })).toBe(false);
		for (const bad of [
			null,
			undefined,
			true,
			[],
			"place",
			{ offset: -1, finishedWords: 0 },
			{ offset: 0.5, finishedWords: 0 },
			{ offset: 0, finishedWords: -1 },
			{ offset: Number.NaN, finishedWords: 0 },
			{ offset: Number.POSITIVE_INFINITY, finishedWords: 0 },
			{ offset: Number.MAX_SAFE_INTEGER + 1, finishedWords: 0 },
			{ offset: "1", finishedWords: 0 },
		])
			expect(isRetypePlace(bad), JSON.stringify(bad)).toBe(false);
	});

	it("carries a deleted marker that is exactly its own shape", () => {
		expect(isDeletedRetypePlace(DELETED_RETYPE_PLACE)).toBe(true);
		expect(isDeletedRetypePlace({ deleted: true })).toBe(true);
		expect(isDeletedRetypePlace({ deleted: false })).toBe(false);
		expect(isDeletedRetypePlace({ deleted: true, extra: 1 })).toBe(false);
		expect(isDeletedRetypePlace(null)).toBe(false);
		expect(isRetypePlaceValue(DELETED_RETYPE_PLACE)).toBe(true);
		expect(isRetypePlaceValue({ offset: 1, finishedWords: 2 })).toBe(true);
		expect(isRetypePlaceValue({ deleted: "yes" })).toBe(false);
		expect(isRetypePlaceValue(null)).toBe(false);
	});
});
