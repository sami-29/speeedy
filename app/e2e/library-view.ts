import type { Page } from "@playwright/test";

/** The Library shows Recent cards by default. A spec that reads its rows asks for the table. */
export const asTable = (page: Page) =>
	page.addInitScript(() =>
		localStorage.setItem("speeedy.library", JSON.stringify({ view: "table" })),
	);
