import { expect, type Page } from "@playwright/test";

export type SeedSession = {
	wordsRead: number;
	wpm: number;
	activeMs: number;
	documentId?: string | null;
	finished?: true;
};

/**
 * Puts Sessions straight into the Library's database, as if they had been read yesterday at
 * noon, one minute apart. Leaves the page on the Library.
 */
export async function seedSessions(
	page: Page,
	sessions: readonly SeedSession[],
): Promise<void> {
	await page.goto("/library");
	await expect(page.locator("main h1")).toBeVisible();
	await page.evaluate(async (rows) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("speeedy-library");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const day = new Date();
		day.setDate(day.getDate() - 1);
		day.setHours(12, 0, 0, 0);
		const pad = (n: number) => String(n).padStart(2, "0");
		const date = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction("sessions", "readwrite");
			rows.forEach((row, i) => {
				tx.objectStore("sessions").put({
					id: `seed-${i}`,
					date,
					startedAt: day.getTime() + i * 60_000,
					documentId: null,
					...row,
				});
			});
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	}, sessions);
}

/** Every Session in the Library's database. */
export function storedSessions(page: Page): Promise<Record<string, unknown>[]> {
	return page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("speeedy-library");
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const rows = await new Promise<Record<string, unknown>[]>(
			(resolve, reject) => {
				const request = db
					.transaction("sessions")
					.objectStore("sessions")
					.getAll();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			},
		);
		db.close();
		return rows;
	});
}
