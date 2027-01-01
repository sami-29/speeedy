import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type Document, hashDocument } from "@speeedy/contracts";
import { type Answer, fakeApi } from "./fake-api.ts";
import { openHydrated } from "./hydrated.ts";

// Ticket 56: the account page's one Sync status line, turning Sync off, Plus ended, signed
// out from elsewhere, an app too old for the server, sign-out's "Also remove my synced
// Library", and a document in a newer format. The Worker does not run under `vite preview`,
// so each test answers `/api/*` itself.

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const DAY = 24 * 60 * 60 * 1000;

const DOCUMENT: Document = {
	version: 1,
	blocks: [{ kind: "paragraph", text: "Alpha starts it.", spans: [] }],
};
const TITLE = "From the account";

async function record() {
	return {
		id: "doc-account",
		contentHash: await hashDocument(DOCUMENT),
		language: "en",
		title: TITLE,
		titleChangedAt: 0,
		languageOverride: null,
		languageOverrideChangedAt: 0,
		position: { block: 0, offset: 0 },
		progress: 0,
		positionChangedAt: 0,
	};
}

async function pullAnswer(documents: unknown[] = []) {
	return {
		generation: "gen-1",
		documents,
		tombstones: [],
		sessions: [],
		settings: {},
		dailyGoalChanges: [],
		trainingResults: [],
		cursor: "gen-1.1",
		reset: false,
		hasMore: false,
		usedBytes: 1000,
		account: "acct-1",
	};
}

/** Signed in as acct-1 with Sync on; the pull answers each of `pulls` in turn. */
async function syncing(
	page: Page,
	options: {
		consent?: Record<string, unknown>;
		pulls?: Answer[];
		text?: Document | Record<string, unknown>;
	} = {},
) {
	await fakeApi(page, "/api/auth/sign-ins", [
		200,
		{
			email: "reader@example.com",
			signIns: [
				{ id: "here", surface: "web", lastUsedAt: Date.now(), current: true },
			],
		},
	]);
	const consents = await fakeApi(page, "/api/sync/consent", [
		200,
		options.consent ?? { sync: true, consent: "on", account: "acct-1" },
	]);
	const pulls = await fakeApi(
		page,
		"/api/sync/pull",
		...(options.pulls ?? [[200, await pullAnswer()]]),
	);
	await fakeApi(page, "/api/sync/push", [
		200,
		{ cursor: "gen-1.2", refused: [] },
	]);
	const text = options.text ?? DOCUMENT;
	await page.route("**/api/sync/documents/**", (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(text),
		}),
	);
	return { consents, pulls };
}

const status = (page: Page) => page.getByTestId("account-sync-status");

test("the status line says when Sync last ran, runs it now, and says when Speeedy can't be reached", async ({
	page,
}) => {
	const { pulls } = await syncing(page, {
		pulls: [
			[200, await pullAnswer()],
			[503, { error: "down" }],
		],
	});
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced 1 minute ago");
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	await status(page).getByRole("button", { name: "Sync now" }).click();
	await expect(status(page)).toHaveText(
		"Last synced 1 minute ago. Couldn't reach Speeedy. Your changes are saved on this device and will sync when it's back.",
	);
	expect(pulls.length).toBeGreaterThanOrEqual(2);
});

test("turning Sync off asks once, and turning it on again shows the consent screen", async ({
	page,
}) => {
	const { consents } = await syncing(page);
	await openHydrated(page, "/account");
	await page.getByRole("button", { name: "Turn Sync off" }).click();
	const dialog = page.getByTestId("sync-off-confirm");
	await expect(dialog).toContainText(
		"This deletes your synced copy from our servers now. This device keeps everything.",
	);
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	await dialog.getByRole("button", { name: "Turn Sync off" }).click();
	await expect(status(page)).toContainText("Sync is off");
	expect(consents).toContainEqual({ consent: "off" });

	await page.getByRole("button", { name: "Turn Sync back on" }).click();
	await expect(page.getByTestId("sync-consent")).toBeVisible();
});

test("Plus ended: Sync is paused, with the dates and a way to resubscribe", async ({
	page,
}) => {
	const endedAt = Date.UTC(2026, 10, 3, 12);
	await syncing(page, {
		consent: {
			sync: false,
			consent: "on",
			account: "acct-1",
			plusEnded: { endedAt, keptUntil: endedAt + 30 * DAY },
		},
	});
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText(
		"Sync is paused and your Library is safe on this device.",
	);
	await expect(status(page)).toContainText("Plus ended on");
	await expect(
		status(page).getByRole("link", { name: "Resubscribe" }),
	).toHaveAttribute("href", "/plus");
});

test("an app too old for the server is told to update, and the reader is told nothing", async ({
	page,
}) => {
	await syncing(page, {
		pulls: [[426, { error: "protocol_unsupported", current: 9 }]],
	});
	await openHydrated(page, "/account");
	await expect(status(page)).toHaveText("Update Speeedy to keep syncing.");
});

test("a device signed out from elsewhere says so, with a way back in", async ({
	page,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem(
			"speeedy.sync-status",
			JSON.stringify({ account: "acct-1", lastSyncedAt: Date.now() - 60_000 }),
		),
	);
	await fakeApi(page, "/api/auth/sign-ins", [401, { error: "signed_out" }]);
	await fakeApi(page, "/api/sync/consent", [401, { error: "signed_out" }]);
	await openHydrated(page, "/account");
	const line = page.getByTestId("account-sync-signed-out");
	await expect(line).toContainText(
		"You were signed out on this device. Sign in to keep syncing.",
	);
	await expect(line.getByRole("link", { name: "Sign in" })).toBeVisible();
});

/**
 * Once the session ends, the account no longer answers this browser. `meanwhile` runs while
 * the sign-out request is on its way.
 */
async function signOutEnds(page: Page, meanwhile?: () => Promise<void>) {
	const signOuts: unknown[] = [];
	await page.route("**/api/auth/sign-out", async (route) => {
		signOuts.push(route.request().postDataJSON());
		await meanwhile?.();
		await page.unroute("**/api/auth/sign-ins");
		await page.unroute("**/api/sync/consent");
		await page.unroute("**/api/sync/pull");
		await fakeApi(page, "/api/auth/sign-ins", [401, { error: "signed_out" }]);
		await fakeApi(page, "/api/sync/consent", [401, { error: "signed_out" }]);
		await fakeApi(page, "/api/sync/pull", [401, { error: "signed_out" }]);
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: "{}",
		});
	});
	return signOuts;
}

test("a text still on its way when the Library is removed does not come back", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	await signOutEnds(page);
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	let asked = 0;
	await page.route("**/api/sync/documents/**", async (route) => {
		asked++;
		await arrived;
		// The page may have dropped the request by now.
		await route
			.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(DOCUMENT),
			})
			.catch(() => undefined);
	});
	await openHydrated(page, "/account");
	await expect.poll(() => asked).toBe(1);
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(
		page.getByRole("status").filter({ hasText: "Signed out." }),
	).toContainText("Your synced Library is removed from this device");
	arrive();
	await openHydrated(page, "/library");
	await expect(page.getByTestId("recent-card")).toHaveCount(0);
});

/** Saves one clip as Listen's audio cache does, for sign-out to clear (ticket 122). */
async function saveVoiceAudio(page: Page) {
	await page.evaluate(
		() =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open("speeedy-voice-audio", 1);
				open.onupgradeneeded = () => {
					open.result.createObjectStore("clips", { keyPath: "key" });
					open.result
						.createObjectStore("meta", { keyPath: "key" })
						.createIndex("byUsed", "used");
				};
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction(["clips", "meta"], "readwrite");
					tx.objectStore("clips").put({
						key: "sentence",
						samples: new Float32Array(10),
						sampleRate: 24_000,
						words: [],
					});
					tx.objectStore("meta").put({ key: "sentence", bytes: 40, used: 1 });
					tx.oncomplete = () => {
						db.close();
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
			}),
	);
}

/** How many clips the saved voice audio holds, read in the page. */
async function savedClips(page: Page) {
	return page.evaluate(
		() =>
			new Promise<number>((resolve, reject) => {
				const open = indexedDB.open("speeedy-voice-audio", 1);
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const count = db.transaction("clips").objectStore("clips").count();
					count.onsuccess = () => {
						db.close();
						resolve(count.result);
					};
				};
			}),
	);
}

test("signing out can remove the synced Library from this device", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	// Security L1: a Listen in another tab saves a sentence while the sign-out is on its way.
	const signOuts = await signOutEnds(page, () => saveVoiceAudio(page));
	await openHydrated(page, "/library");
	await expect(
		page.getByTestId("recent-card").filter({ hasText: TITLE }),
	).not.toContainText("Not downloaded yet");

	await openHydrated(page, "/account");
	await saveVoiceAudio(page);
	const remove = page.getByRole("checkbox", {
		name: "Also remove my synced Library from this device",
	});
	await expect(remove).not.toBeChecked();
	await remove.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(
		page.getByRole("status").filter({ hasText: "Signed out." }),
	).toHaveText(
		"Signed out. Your synced Library is removed from this device and stays in your account.",
	);
	expect(signOuts).toHaveLength(1);
	// Cleared again once the session has ended.
	await expect.poll(() => savedClips(page)).toBe(0);

	await openHydrated(page, "/library");
	await expect(
		page.getByTestId("recent-card").filter({ hasText: TITLE }),
	).toHaveCount(0);
});

test("says the Library is removed only once the saved voice audio is cleared again", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	await signOutEnds(page, () =>
		// Another tab holds the saved audio, so the page's next clear waits for it.
		page.evaluate(
			() =>
				new Promise<void>((resolve) => {
					const open = indexedDB.open("speeedy-voice-audio", 1);
					open.onsuccess = () => {
						let held = true;
						Object.assign(window, {
							freeAudio: () => {
								held = false;
							},
						});
						const meta = open.result
							.transaction(["clips", "meta"], "readwrite")
							.objectStore("meta");
						const hold = () => {
							resolve();
							if (held) meta.count().onsuccess = hold;
						};
						meta.count().onsuccess = hold;
					};
				}),
		),
	);
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced");
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	const said = page.getByRole("status").filter({ hasText: "Signed out." });
	await expect(
		page.getByRole("heading", { name: "Account", exact: true, level: 2 }),
	).toHaveCount(0);
	await expect(said).toHaveCount(0);
	await page.evaluate(() =>
		(window as unknown as { freeAudio: () => void }).freeAudio(),
	);
	await expect(said).toContainText(
		"Your synced Library is removed from this device",
	);
});

test("says so when voice audio saved during the sign-out cannot be cleared, and clears it on another try", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	await signOutEnds(page, async () => {
		await saveVoiceAudio(page);
		// From here the page cannot write to the saved audio.
		await page.evaluate(() => {
			const real = IDBDatabase.prototype.transaction;
			IDBDatabase.prototype.transaction = function (...asked) {
				if (this.name === "speeedy-voice-audio" && asked[1] === "readwrite")
					throw new DOMException("stuck", "UnknownError");
				return real.apply(this, asked);
			};
			Object.assign(window, {
				freeAudio: () => {
					IDBDatabase.prototype.transaction = real;
				},
			});
		});
	});
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced");
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	const left = page.getByTestId("account-audio-left");
	await expect(left.getByRole("alert")).toHaveText(
		"Some voice audio may still be saved on this device. It couldn't be removed.",
	);
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);
	await left.getByRole("button", { name: "Try again" }).click();
	await expect(left).toBeVisible();
	expect(await savedClips(page)).toBe(1);

	await page.evaluate(() =>
		(window as unknown as { freeAudio: () => void }).freeAudio(),
	);
	await left.getByRole("button", { name: "Try again" }).click();
	await expect(left).toHaveCount(0);
	await expect(
		page.getByText("The voice audio saved on this device is removed."),
	).toBeFocused();
	expect(await savedClips(page)).toBe(0);
});

test("a plain sign-out keeps the Library and the saved voice audio", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	const signOuts = await signOutEnds(page);
	await openHydrated(page, "/account");
	await saveVoiceAudio(page);
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(
		page.getByRole("status").filter({ hasText: "Signed out." }),
	).toHaveText("Signed out. Your Library and settings stay on this device.");
	expect(signOuts).toHaveLength(1);
	expect(await savedClips(page)).toBe(1);
});

test("a removal that fails keeps the reader signed in, to try again or sign out anyway", async ({
	page,
}) => {
	const down: Answer = [503, { error: "down" }];
	const whole: Answer = [200, await pullAnswer([await record()])];
	await syncing(page, { pulls: [whole, down] });
	const signOuts = await signOutEnds(page);
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced");
	await saveVoiceAudio(page);
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	const choice = page.getByTestId("account-remove-failed");
	await expect(choice.getByRole("alert")).toHaveText(
		"Couldn't reach Speeedy, so you're still signed in and your synced Library is still on this device.",
	);
	const retry = choice.getByRole("button", { name: "Try again" });
	await expect(retry).toBeFocused();
	expect(signOuts).toHaveLength(0);
	const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	expect(results.violations).toEqual([]);

	await retry.click();
	await expect(retry).toBeFocused();
	expect(signOuts).toHaveLength(0);

	await choice.getByRole("button", { name: "Sign out anyway" }).click();
	await expect(
		page.getByRole("status").filter({ hasText: "Signed out." }),
	).toContainText(
		"Couldn't reach Speeedy, so your synced Library stays on this device.",
	);
	expect(signOuts).toHaveLength(1);
	expect(await savedClips(page)).toBe(1);
	await openHydrated(page, "/library");
	await expect(
		page.getByTestId("recent-card").filter({ hasText: TITLE }),
	).toHaveCount(1);
});

test("trying the removal again once Speeedy is back signs out with the Library gone", async ({
	page,
}) => {
	const whole: Answer = [200, await pullAnswer([await record()])];
	let down = false;
	await syncing(page, { pulls: [whole] });
	await page.route("**/api/sync/pull", (route) =>
		down ? route.fulfill({ status: 503, body: "{}" }) : route.fallback(),
	);
	await signOutEnds(page);
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced");
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	down = true;
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	const retry = page.getByRole("button", { name: "Try again" });
	await expect(retry).toBeVisible();
	down = false;
	await retry.click();
	await expect(
		page.getByRole("status").filter({ hasText: "Signed out." }),
	).toContainText("Your synced Library is removed from this device");
	await openHydrated(page, "/library");
	await expect(page.getByTestId("recent-card")).toHaveCount(0);
});

test("a sign-out that fails after the removal brings the Library back", async ({
	page,
}) => {
	await syncing(page, { pulls: [[200, await pullAnswer([await record()])]] });
	await fakeApi(page, "/api/auth/sign-out", [500, { error: "down" }]);
	await openHydrated(page, "/account");
	await expect(status(page)).toContainText("Last synced");
	await page
		.getByRole("checkbox", {
			name: "Also remove my synced Library from this device",
		})
		.check();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(
		page.getByText("Something went wrong on our side."),
	).toBeVisible();
	await openHydrated(page, "/library");
	await expect(
		page.getByTestId("recent-card").filter({ hasText: TITLE }),
	).toHaveCount(1);
});

test("a document in a newer format says to update Speeedy", async ({
	page,
}) => {
	await syncing(page, {
		pulls: [[200, await pullAnswer([await record()])]],
		text: { version: 99, pages: [] },
	});
	await openHydrated(page, "/library");
	const card = page.getByTestId("recent-card").filter({ hasText: TITLE });
	await card.getByRole("button").first().click();
	await expect(page.getByTestId("reader-newer-format")).toContainText(
		"Update Speeedy to open this document",
	);
	await openHydrated(page, "/library");
	await expect(card).toContainText("Update Speeedy to open this document");
});
