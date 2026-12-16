/**
 * Sync's merge rules as pure functions: records in, merged records out. Nothing here
 * touches IndexedDB, the network or a clock, so the app and the Worker run the same rules.
 */

export { SyncError, type SyncErrorCode } from "./errors.ts";
export {
	canonicalJson,
	mergeDocument,
	mergeInsertOnce,
	mergeSession,
	mergeSessions,
	mergeSettings,
	mergeTombstone,
	mergeTombstones,
	pickLatest,
} from "./merge.ts";
export {
	isSettingValue,
	SETTING_KINDS,
	SYNCED_SETTINGS,
	type SyncedSetting,
} from "./settings.ts";
export { applyPush, syncDevice, syncFields } from "./sync.ts";
export type * from "./types.ts";
