import { describe, expect, it } from "vitest";
import { formatBytes, formatStorageEstimate } from "../src/lib/diagnostics.ts";

describe("local diagnostics formatting", () => {
	it("formats byte counts compactly", () => {
		expect(formatBytes(0)).toBe("0 B");
		expect(formatBytes(-5)).toBe("0 B");
		expect(formatBytes(1023)).toBe("1023 B");
		expect(formatBytes(1024)).toBe("1.0 KB");
		expect(formatBytes(1536)).toBe("1.5 KB");
		expect(formatBytes(10 * 1024)).toBe("10 KB");
		expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
		expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
	});

	it("formats the storage estimate as used over quota, or null when unavailable", () => {
		expect(formatStorageEstimate({ usage: 2048, quota: 1024 * 1024 })).toBe(
			"2.0 KB / 1.0 MB",
		);
		expect(formatStorageEstimate(null)).toBeNull();
		expect(formatStorageEstimate(undefined)).toBeNull();
		expect(formatStorageEstimate({ usage: 2048 })).toBeNull();
		expect(formatStorageEstimate({ usage: 2048, quota: 0 })).toBeNull();
	});
});
