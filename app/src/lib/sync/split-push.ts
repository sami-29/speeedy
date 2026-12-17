import type { Push } from "@speeedy/sync";

// The Worker reads a push of up to 1 MB and runs a few D1 statements for each record, so a
// long history goes up in several (security review of ticket 55, M4). Each one stands on its
// own: what reached the account before a failure is not sent again.

const MAX_RECORDS = 150;
const MAX_BYTES = 500_000;

/** The kinds of record a push holds, deletes first. */
const LISTS = [
	"tombstones",
	"documents",
	"sessions",
	"dailyGoalChanges",
	"trainingResults",
] as const;

export const emptyPush = (): Push => ({
	documents: [],
	uploads: [],
	tombstones: [],
	sessions: [],
	settings: {},
	dailyGoalChanges: [],
	trainingResults: [],
});

const countOf = (push: Push): number =>
	LISTS.reduce((sum, list) => sum + push[list].length, 0) +
	Object.keys(push.settings).length;

export const isEmptyPush = (push: Push): boolean => countOf(push) === 0;

/** The push in two halves, to find the record the server refuses it for; null for one record. */
export function halvePush(push: Push): Push[] | null {
	const count = countOf(push);
	return count < 2 ? null : splitPush(push, Math.ceil(count / 2));
}

type Add = { bytes: number; into: (push: Push) => void };

const encoder = new TextEncoder();
const sizeOf = (value: unknown) =>
	encoder.encode(JSON.stringify(value)).length + 1;

/** The same records in pushes the Worker takes, in order. Always at least one, maybe empty. */
export function splitPush(
	push: Push,
	maxRecords = MAX_RECORDS,
	maxBytes = MAX_BYTES,
): Push[] {
	const uploads = new Set(push.uploads);
	const adds: Add[] = LISTS.flatMap((list) =>
		push[list].map((record) => ({
			bytes: sizeOf(record),
			into(part: Push) {
				(part[list] as unknown[]).push(record);
				if (list === "documents" && uploads.has(record.id))
					part.uploads.push(record.id);
			},
		})),
	);
	for (const [key, entry] of Object.entries(push.settings))
		adds.push({
			bytes: sizeOf(entry) + key.length,
			into(part) {
				part.settings = { ...part.settings, [key]: entry };
			},
		});

	let part = emptyPush();
	const parts = [part];
	let records = 0;
	let bytes = 0;
	for (const add of adds) {
		if (
			records > 0 &&
			(records >= maxRecords || bytes + add.bytes > maxBytes)
		) {
			part = emptyPush();
			parts.push(part);
			records = 0;
			bytes = 0;
		}
		add.into(part);
		records++;
		bytes += add.bytes;
	}
	return parts;
}
