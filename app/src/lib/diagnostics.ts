/** Local diagnostics formatting for bug reports. Values only: never document text or URLs. */

export type StorageEstimateLike =
	| { usage?: number; quota?: number }
	| null
	| undefined;

/** `0 B`, `512 B`, `1.5 KB`, `12.3 MB`, `1.0 GB`. */
export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	const text =
		unit === 0
			? String(Math.round(value))
			: value >= 10
				? String(Math.round(value))
				: value.toFixed(1);
	return `${text} ${units[unit]}`;
}

/** The browser's storage estimate as `used / quota`, or null when it has none. */
export function formatStorageEstimate(
	estimate: StorageEstimateLike,
): string | null {
	if (
		!estimate ||
		typeof estimate.usage !== "number" ||
		typeof estimate.quota !== "number" ||
		estimate.quota <= 0
	) {
		return null;
	}
	return `${formatBytes(estimate.usage)} / ${formatBytes(estimate.quota)}`;
}
