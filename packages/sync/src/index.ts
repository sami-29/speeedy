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
	textSpeedFields,
} from "./merge.ts";
export {
	claimsSetting,
	isRetypePlaceSetting,
	isSettingTime,
	isSettingValue,
	isSyncedSetting,
	isThemeSetting,
	MAX_SETTING_TIME,
	SETTING_KINDS,
	SYNCED_SETTINGS,
	type SyncedSetting,
} from "./settings.ts";
export { type SyncedCopies, syncedCopies } from "./sign-out.ts";
export { applyPush, believedHere, syncDevice, syncFields } from "./sync.ts";
export { capTitle, MAX_TITLE_LENGTH } from "./title.ts";
export type * from "./types.ts";
export { isPushableSetting } from "./validate.ts";
