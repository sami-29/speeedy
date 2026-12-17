import {
	canonicalJson,
	mergeDocument,
	mergeSession,
	mergeSettings,
	mergeTombstone,
} from "./merge.ts";
import { SYNCED_SETTINGS } from "./settings.ts";
import { syncFields } from "./sync.ts";
import type { DeviceState, ServerState } from "./types.ts";

/**
 * What "Also remove my synced Library from this device" may take (tickets 49, 56): the
 * signing-out Account's documents (with their Positions) and Sessions that the account holds
 * exactly as this device does. `unsynced` counts the Account's changes the account has not
 * got yet: they stay, and the reader is told.
 */
export type SyncedCopies = {
	documents: string[];
	sessions: string[];
	unsynced: number;
};

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

export function syncedCopies(input: {
	account: string;
	device: DeviceState;
	server: ServerState;
	syncedSettings?: readonly string[];
}): SyncedCopies {
	const { account, device, server } = input;
	const mine = (record: { owner?: string }) => record.owner === account;
	const live = new Map(server.documents.map((doc) => [doc.id, doc]));
	const dead = new Map(server.tombstones.map((each) => [each.id, each]));
	const keptHere = new Set(
		device.documents.filter((doc) => doc.deviceOnly).map((doc) => doc.id),
	);
	const documents: string[] = [];
	const sessions: string[] = [];
	let unsynced = 0;

	for (const doc of device.documents) {
		if (!mine(doc) || doc.deviceOnly) continue;
		const held = live.get(doc.id);
		if (held !== undefined && held.contentHash === doc.contentHash) {
			if (same(mergeDocument(syncFields(doc), held), held))
				documents.push(doc.id);
			else unsynced++;
			continue;
		}
		// Deleted in the account, or a text that never arrived here: nothing to send.
		if (dead.has(doc.id) || doc.awaitingText === true) continue;
		unsynced++;
	}

	const serverSessions = new Map(
		server.sessions.map((each) => [each.id, each]),
	);
	for (const each of device.sessions) {
		if (!mine(each) || each.localOnly === true) continue;
		if (each.documentId !== null && keptHere.has(each.documentId)) continue;
		const held = serverSessions.get(each.id);
		const { owner: _owner, ...record } = each;
		if (held !== undefined && same(mergeSession(record, held), held))
			sessions.push(each.id);
		else unsynced++;
	}

	for (const each of device.tombstones) {
		if (!mine(each) || !live.has(each.id)) continue;
		const held = dead.get(each.id);
		const { owner: _owner, ...record } = each;
		if (held === undefined || !same(mergeTombstone(held, record), held))
			unsynced++;
	}

	const keys = new Set(input.syncedSettings ?? SYNCED_SETTINGS);
	for (const [key, entry] of Object.entries(device.settings)) {
		if (!keys.has(key) || !mine(entry) || entry.localOnly === true) continue;
		const theirs = Object.hasOwn(server.settings, key)
			? server.settings[key]
			: undefined;
		const here = { value: entry.value, changedAt: entry.changedAt };
		const merged = mergeSettings(
			{ [key]: here },
			theirs === undefined ? {} : { [key]: theirs },
		)[key];
		if (!same(merged, theirs)) unsynced++;
	}

	const inServer = (records: readonly { id: string }[]) => {
		const ids = new Set(records.map((each) => each.id));
		return (record: { id: string }) => ids.has(record.id);
	};
	const goalHeld = inServer(server.dailyGoalChanges);
	const resultHeld = inServer(server.trainingResults);
	for (const each of device.dailyGoalChanges)
		if (mine(each) && each.localOnly !== true && !goalHeld(each)) unsynced++;
	for (const each of device.trainingResults)
		if (mine(each) && each.localOnly !== true && !resultHeld(each)) unsynced++;

	return {
		documents: documents.sort(),
		sessions: sessions.sort(),
		unsynced,
	};
}
