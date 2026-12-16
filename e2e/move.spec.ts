import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type BrowserContext, expect, test } from "@playwright/test";

// The Move across two real origins (ADR 0006). `https://speeedy.pages.dev` is this 1.x build
// (the dev server, routed); `https://speeedy.app` is a 2.0 build when SPEEEDY_APP_BUILD names
// its directory (e.g. app/build on the 2.0 branch), or else a stand-in receiver that speaks
// the same protocol as 2.0's `/move`.
const PAGES = "https://speeedy.pages.dev";
const APP = "https://speeedy.app";
const LOCAL = "http://localhost:5173";
const APP_BUILD = process.env.SPEEEDY_APP_BUILD;

// pages.dev keeps the path, query and hash. A real 2.0 build then sends an old 1.x hash link
// on to its own page for it, so there the test checks where the reader ends up.
const landsOn = (sent: string, real2: string) =>
	`${APP}${APP_BUILD ? real2 : sent}`;

const TYPES: Record<string, string> = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
	".webmanifest": "application/manifest+json",
	".wasm": "application/wasm",
};

// Speaks 2.0's `/move` protocol: ready, then payload in, then done out. It keeps what it got
// in its own storage so the test can read it back from the speeedy.app origin.
const STAND_IN_RECEIVER = `<!doctype html><title>Move</title><p id="state">waiting</p><script>
const from = "${PAGES}";
addEventListener("message", (event) => {
	if (event.origin !== from || event.source !== opener) return;
	const data = event.data;
	if (!data || data.type !== "speeedy:move:payload" || data.version !== 1) return;
	localStorage.setItem("received", JSON.stringify(data.payload));
	document.getElementById("state").textContent = "done";
	opener.postMessage({ type: "speeedy:move:done", version: 1, imported: data.payload.documents.length, duplicate: 0, skipped: 0 }, from);
});
if (opener) opener.postMessage({ type: "speeedy:move:ready", version: 1 }, from);
</script>`;

async function serveBuild(path: string) {
	const clean = path === "/" ? "/index.html" : path;
	for (const candidate of [clean, `${clean}.html`, `${clean}/index.html`]) {
		try {
			const body = await readFile(join(APP_BUILD as string, candidate));
			return {
				status: 200,
				contentType: TYPES[extname(candidate)] ?? "application/octet-stream",
				body,
			};
		} catch {
			// Try the next shape a prerendered route can take.
		}
	}
	return { status: 404, body: "not found" };
}

async function twoOrigins(context: BrowserContext) {
	await context.route(`${PAGES}/**`, async (route) => {
		const url = new URL(route.request().url());
		const response = await route.fetch({
			url: `${LOCAL}${url.pathname}${url.search}`,
		});
		await route.fulfill({ response });
	});
	await context.route(`${APP}/**`, async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname.startsWith("/api/")) {
			await route.fulfill({ status: 204, body: "" });
			return;
		}
		if (APP_BUILD) {
			await route.fulfill(await serveBuild(url.pathname));
			return;
		}
		await route.fulfill({
			status: 200,
			contentType: "text/html",
			body:
				url.pathname === "/move"
					? STAND_IN_RECEIVER
					: "<!doctype html><title>Speeedy</title><p>speeedy.app</p>",
		});
	});
}

const DOC = {
	id: "doc-1",
	title: "The Move test document",
	text: "Speeedy carries this Library across. ".repeat(40).trim(),
	wordCount: 200,
	savedAt: "2026-10-01T10:00:00.000Z",
	resumeWordIndex: 60,
	completionPercent: 30,
};

test.use({ serviceWorkers: "block" });

test("a reader with a 1.x Library brings it to speeedy.app in one click", async ({
	context,
	page,
}) => {
	await twoOrigins(context);
	// A static file on pages.dev, so the Library can be written before the app decides.
	await page.goto(`${PAGES}/robots.txt`);
	await page.evaluate(
		(doc) =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open("speeedy-db", 2);
				open.onupgradeneeded = () => {
					open.result.createObjectStore("profile");
					open.result.createObjectStore("documents", { keyPath: "id" });
				};
				open.onsuccess = () => {
					const tx = open.result.transaction(
						["documents", "profile"],
						"readwrite",
					);
					tx.objectStore("documents").put(doc);
					tx.objectStore("profile").put(
						{ totalWordsRead: 600 },
						"user-profile",
					);
					tx.oncomplete = () => {
						open.result.close();
						localStorage.setItem("speeedy:last-doc-id", doc.id);
						resolve();
					};
					tx.onerror = () => reject(tx.error);
				};
				open.onerror = () => reject(open.error);
			}),
		DOC,
	);

	await page.goto(`${PAGES}/`);
	await expect(
		page.getByRole("heading", { name: "Speeedy has moved to speeedy.app" }),
	).toBeVisible();

	const popupOpened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Bring my Library" }).click();
	const popup = await popupOpened;
	expect(new URL(popup.url()).origin).toBe(APP);

	await expect(
		page.getByRole("heading", { name: "Your Library is on speeedy.app" }),
	).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByText("1 document brought over")).toBeVisible();

	if (APP_BUILD) {
		// The real 2.0 Library now holds the document.
		await popup.goto(`${APP}/library`);
		await expect(popup.getByText(DOC.title)).toBeVisible({ timeout: 30_000 });
	} else {
		const received = JSON.parse(
			(await popup.evaluate(() => localStorage.getItem("received"))) ?? "null",
		);
		expect(received.documents).toEqual([DOC]);
		expect(received.lastDocumentId).toBe(DOC.id);
	}

	// Next visit goes straight on, keeping the path (a fresh load, not a hash change).
	await page.goto("about:blank");
	await page.goto(`${PAGES}/#/benchmark`);
	await expect(page).toHaveURL(landsOn("/#/benchmark", "/reading-speed-test"));
});

test("a browser with no 1.x Library goes straight to the same page on speeedy.app", async ({
	context,
	page,
}) => {
	await twoOrigins(context);
	await page.goto(`${PAGES}/?x=1#/learn`);
	await expect(page).toHaveURL(landsOn("/?x=1#/learn", "/learn"));
});

test("starting fresh deletes nothing and goes on to speeedy.app", async ({
	context,
	page,
}) => {
	await twoOrigins(context);
	await page.goto(`${PAGES}/robots.txt`);
	await page.evaluate(
		(doc) =>
			new Promise<void>((resolve) => {
				const open = indexedDB.open("speeedy-db", 2);
				open.onupgradeneeded = () => {
					open.result.createObjectStore("profile");
					open.result.createObjectStore("documents", { keyPath: "id" });
				};
				open.onsuccess = () => {
					const tx = open.result.transaction("documents", "readwrite");
					tx.objectStore("documents").put(doc);
					tx.oncomplete = () => {
						open.result.close();
						resolve();
					};
				};
			}),
		DOC,
	);
	await page.goto(`${PAGES}/`);
	await page.getByRole("button", { name: "Start fresh" }).click();
	await expect(
		page.getByRole("heading", { name: "Start without your Library?" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Start fresh" }).click();
	await expect(page).toHaveURL(`${APP}/`);

	// The Library is still on pages.dev, and ?move offers it again.
	await page.goto(`${PAGES}/?move`);
	await expect(
		page.getByRole("heading", { name: "Speeedy has moved to speeedy.app" }),
	).toBeVisible();
});
