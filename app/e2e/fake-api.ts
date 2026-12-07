import type { Page, Route } from "@playwright/test";

export type Answer = [status: number, body: unknown];

/**
 * Answers each call to `path` with the next answer, keeping the last one, and records the
 * JSON bodies sent. The Worker does not run under `vite preview`, so e2e specs stand in for it.
 */
export async function fakeApi(page: Page, path: string, ...answers: Answer[]) {
	const bodies: unknown[] = [];
	await page.route(`**${path}`, async (route: Route) => {
		bodies.push(route.request().postDataJSON());
		const [status, body] = answers[
			Math.min(bodies.length, answers.length) - 1
		] ?? [500, {}];
		await route.fulfill({
			status,
			contentType: "application/json",
			body: JSON.stringify(body),
		});
	});
	return bodies;
}
