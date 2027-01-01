import { expect, type Page } from "@playwright/test";
import {
	AI_PROVENANCE_SCHEMA,
	type AiKind,
	type AiProvenance,
	type AiState,
	type AiUsage,
	planSnapshot,
} from "@speeedy/contracts";
import { openHydrated } from "./hydrated.ts";

// The stand-in for the Worker's AI routes and the helpers every Quiz me journey uses. Nothing
// here reaches a real service.

export const AI_ACCURACY =
	"AI isn't always accurate. Double-check anything important.";
export const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** `The traveller p4s2 ...` is the 3rd sentence of the 5th paragraph, 15 words each. */
export const sentence = (p: number, s: number) =>
	`The traveller p${p}s${s} walked along the old road and saw that the river was wide.`;
export const paragraph = (p: number) =>
	Array.from({ length: 7 }, (_, s) => sentence(p, s)).join(" ");
// 30 paragraphs of 105 words: 12 minutes at 250 WPM, enough for every flow below.
export const TRAVEL = Array.from({ length: 30 }, (_, p) => paragraph(p)).join(
	"\n\n",
);
export const FRENCH = Array.from({ length: 30 }, (_, p) =>
	Array.from(
		{ length: 7 },
		(_, s) =>
			`Le voyageur p${p}s${s} marchait le long de la vieille route et il a vu que la rivière était large.`,
	).join(" "),
).join("\n\n");

export const PLUS = planSnapshot({
	entitlement: { plan: "plus", status: "active" },
});
export const FREE = planSnapshot(null);
export const RESETS = Date.UTC(2027, 0, 1);
export const DAY_RESETS = Date.UTC(2026, 11, 10, 0, 0, 0);
export const usageOf = (
	used: number,
	state: AiState = "on",
	limit = 300,
	{
		accountId = "acc-a",
		adult = true,
		permission = false,
		permissionRevision = permission ? 1 : 0,
	}: {
		accountId?: string;
		adult?: boolean;
		permission?: boolean;
		permissionRevision?: number;
	} = {},
): AiUsage => ({
	used,
	limit,
	period: "month",
	resetsAt: RESETS,
	state,
	accountId,
	adult,
	permission,
	permissionRevision,
});
export const dailyUsageOf = (
	used: number,
	state: AiState = "on",
	limit = 3,
	{
		accountId = "acc-a",
		adult = true,
		permission = false,
		permissionRevision = permission ? 1 : 0,
	}: {
		accountId?: string;
		adult?: boolean;
		permission?: boolean;
		permissionRevision?: number;
	} = {},
): AiUsage => ({
	used,
	limit,
	period: "day",
	resetsAt: DAY_RESETS,
	state,
	accountId,
	adult,
	permission,
	permissionRevision,
});

export const quizProvenance = (
	model = "deepseek/deepseek-v4.1-flash-1214",
): AiProvenance => ({
	schema: AI_PROVENANCE_SCHEMA,
	aiGenerated: true,
	kind: "quiz",
	generator: "speeedy",
	model,
	generatedAt: "2027-01-01T12:00:00.000Z",
	generatedFields: ["questions.q", "questions.options"],
	quotedFields: ["questions.evidence"],
});

export const reminderProvenance = (
	model = "anthropic/claude-opus-5.5",
): AiProvenance => ({
	schema: AI_PROVENANCE_SCHEMA,
	aiGenerated: true,
	kind: "reminder",
	generator: "speeedy",
	model,
	generatedAt: "2027-01-01T12:00:00.000Z",
	generatedFields: ["reminder"],
	quotedFields: [],
});

export type Body = { passage: string; language: string };
export type PermissionCall = {
	kind?: AiKind | "all";
	state: "granted" | "withdrawn";
	noticeVersion?: string;
	accountId?: string;
	revision?: number;
	adult?: boolean;
};
export type World = {
	plan: "plus" | "free" | "down";
	usage: AiUsage | "signed_out" | "down";
	/** The Account currently signed in to the fake Worker. */
	accountId: string;
	/** Per-kind permission state held by the fake Worker. */
	permissions: Record<AiKind, boolean>;
	/** Monotonic revision per kind held by the fake Worker. */
	permissionRevisions: Record<AiKind, number>;
	/** Whether `/api/ai/permission` itself should fail (e.g. offline/500). */
	permissionDown?: boolean;
	/** Whether the fake Worker's signed-in Account has confirmed 18+. */
	adult: boolean;
	quiz: (body: Body, call: number) => [number, unknown];
	/** The quiz route answers when this settles. */
	hold?: Promise<void>;
};

export const sentencesOf = (passage: string) =>
	[...passage.matchAll(/The traveller p\d+s\d+ [^.]*\./g)].map(
		(found) => found[0],
	);

/** Five questions whose proving sentences are in `passage`. */
export function quizFrom(
	passage: string,
	usage: AiUsage,
	twist: (question: Record<string, unknown>, i: number) => void = () => {},
) {
	const found = sentencesOf(passage);
	const picks = [0, 3, 10, 17, found.length - 1];
	return {
		questions: picks.map((at, i) => {
			const evidence = found[at] ?? "";
			const question: Record<string, unknown> = {
				q: `Question ${i + 1}: which road did traveller ${/p\d+s\d+/.exec(evidence)?.[0]} walk along?`,
				options: [
					"Along the old road",
					"Over the hill",
					"Under the bridge",
					"Through the town",
				],
				answer: 0,
				evidence,
			};
			twist(question, i);
			return question;
		}),
		provenance: quizProvenance(),
		usage: {
			...usage,
			adult: true,
			permission: true,
			permissionRevision: Math.max(1, usage.permissionRevision),
		},
	};
}

/** The flag config that switches Quiz me and Catch me up on. */
export const AI_FLAGS_ON = {
	version: 1,
	flags: {
		quiz_me: { percent: 100, variant: "on" },
		catch_up: { percent: 100, variant: "on" },
	},
};

/**
 * Injects `AI_FLAGS_ON` on every load, as the app reads `__speeedyFlags`, until the page sets
 * `e2e.ai` to `off` in local storage: then the next load has no config at all.
 */
export async function aiFlagsOn(page: Page) {
	await page.addInitScript((config) => {
		try {
			if (localStorage.getItem("e2e.ai") === "off") return;
		} catch {
			// No storage on this page: the flags go on.
		}
		(window as unknown as Record<string, unknown>).__speeedyFlags = config;
	}, AI_FLAGS_ON);
}

/**
 * A stand-in for the Worker: the plan, the usage and the quiz route. Nothing leaves the page.
 * Quiz me's and Catch me up's flags are on unless `flags` is false.
 */
export async function standIn(
	page: Page,
	start: Partial<World> = {},
	{ flags = true }: { flags?: boolean } = {},
) {
	if (flags) await aiFlagsOn(page);
	const initialUsage = start.usage;
	const startPerm =
		initialUsage && typeof initialUsage === "object"
			? initialUsage.permission
			: false;
	const startAdult =
		initialUsage && typeof initialUsage === "object"
			? initialUsage.adult
			: true;
	const startAccountId =
		initialUsage && typeof initialUsage === "object"
			? initialUsage.accountId
			: "acc-a";
	const startPermissions = {
		...(start.permissions ?? { quiz: startPerm, reminder: startPerm }),
	};
	const world: World = {
		plan: "plus",
		usage: usageOf(14),
		accountId: startAccountId,
		adult: startAdult,
		quiz: (body) => [200, quizFrom(body.passage, usageOf(15))],
		...start,
		permissions: startPermissions,
		permissionRevisions: start.permissionRevisions ?? {
			quiz: startPermissions.quiz ? 1 : 0,
			reminder: startPermissions.reminder ? 1 : 0,
		},
	};
	const seen = {
		plan: 0,
		usage: 0,
		permissions: [] as PermissionCall[],
		quiz: [] as Body[],
		answered: 0,
		aborted: 0,
		/** Requests that carried the reader's text anywhere but the quiz route. */
		leaks: [] as string[],
	};
	await page.route("**/api/plan", async (route) => {
		seen.plan++;
		if (world.plan === "down") return route.abort();
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({ plus: PLUS, free: FREE, down: FREE }[world.plan]),
		});
	});
	await page.route("**/api/ai/usage*", async (route) => {
		seen.usage++;
		if (world.usage === "down") return route.abort();
		if (world.usage === "signed_out")
			return route.fulfill({
				status: 401,
				contentType: "application/json",
				body: JSON.stringify({ error: "signed_out" }),
			});
		const url = new URL(route.request().url());
		const kind = (url.searchParams.get("kind") ?? "quiz") as AiKind;
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				...world.usage,
				accountId: world.accountId,
				adult: world.adult,
				permission: world.permissions[kind] ?? false,
				permissionRevision: world.permissionRevisions[kind] ?? 0,
			}),
		});
	});
	await page.route("**/api/ai/permission", async (route) => {
		if (world.usage === "down" || world.permissionDown) return route.abort();
		if (world.usage === "signed_out")
			return route.fulfill({
				status: 401,
				contentType: "application/json",
				body: JSON.stringify({ error: "signed_out" }),
			});
		const body = route.request().postDataJSON() as PermissionCall;
		seen.permissions.push(body);
		if (body.state === "withdrawn") {
			if (!body.kind || body.kind === "all") {
				world.permissions.quiz = false;
				world.permissions.reminder = false;
				world.permissionRevisions.quiz += 1;
				world.permissionRevisions.reminder += 1;
			} else {
				world.permissions[body.kind] = false;
				world.permissionRevisions[body.kind] += 1;
			}
			return route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ ok: true, state: "withdrawn" }),
			});
		}
		if (body.accountId !== world.accountId) {
			return route.fulfill({
				status: 409,
				contentType: "application/json",
				body: JSON.stringify({ error: "ai_permission_stale" }),
			});
		}
		if (body.adult) world.adult = true;
		if (!world.adult)
			return route.fulfill({
				status: 403,
				contentType: "application/json",
				body: JSON.stringify({ error: "adult_required" }),
			});
		if (body.kind && body.kind !== "all") {
			const current = world.permissionRevisions[body.kind] ?? 0;
			if (body.revision !== current) {
				return route.fulfill({
					status: 409,
					contentType: "application/json",
					body: JSON.stringify({ error: "ai_permission_stale" }),
				});
			}
			world.permissions[body.kind] = true;
			world.permissionRevisions[body.kind] = current + 1;
			return route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					ok: true,
					state: "granted",
					revision: current + 1,
					adult: true,
				}),
			});
		}
		return route.fulfill({
			status: 400,
			contentType: "application/json",
			body: JSON.stringify({ error: "bad_request" }),
		});
	});
	await page.route("**/api/ai/quiz", async (route) => {
		const body = route.request().postDataJSON() as Body;
		seen.quiz.push(body);
		await world.hold;
		if (!world.adult) {
			await route.fulfill({
				status: 403,
				contentType: "application/json",
				body: JSON.stringify({ error: "adult_required" }),
			});
			return;
		}
		if (!world.permissions.quiz) {
			await route.fulfill({
				status: 403,
				contentType: "application/json",
				body: JSON.stringify({ error: "ai_consent_required" }),
			});
			return;
		}
		const [status, answer] = world.quiz(body, seen.quiz.length);
		try {
			await route.fulfill({
				status,
				contentType: "application/json",
				body: JSON.stringify(answer),
			});
		} catch {
			// The page gave up on the request: that is the point of some tests.
		}
		seen.answered++;
	});
	page.on("requestfailed", (request) => {
		if (request.url().endsWith("/api/ai/quiz")) seen.aborted++;
	});
	page.on("request", (request) => {
		if (request.url().endsWith("/api/ai/quiz")) return;
		if ((request.postData() ?? "").includes("The traveller"))
			seen.leaks.push(request.url());
	});
	return { world, seen };
}

/** Holds the quiz route's answer until the returned function is called. */
export function holdQuiz(world: World) {
	let release = () => {};
	world.hold = new Promise<void>((resolve) => {
		release = resolve;
	});
	return () => {
		release();
		world.hold = undefined;
	};
}

/** A `standIn` override for tests where the signed-in Account has already granted AI permission. */
export const PERMITTED: Pick<World, "permissions"> = {
	permissions: { quiz: true, reminder: true },
};

/** Sets the retired pre-160 device-wide key, to verify it no longer grants permission. */
export async function legacyConsent(page: Page) {
	await page.addInitScript(() =>
		localStorage.setItem("speeedy.ai.consent", "true"),
	);
}

export const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
export const check = (page: Page) => page.getByTestId("check-open");
export const panel = (page: Page) => page.getByTestId("check-panel");
export const inPanel = (page: Page, name: string) =>
	panel(page).getByRole("button", { name, exact: true });
export const choice = (page: Page, name: string) =>
	inPanel(page, name === "Quiz me" ? "Quiz me Beta" : name);

export async function open(page: Page, text = TRAVEL) {
	await page.clock.install();
	await openHydrated(page, "/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(text);
	await button(page, "Start").click();
	await expect(page.getByTestId("word")).toHaveText(/\S/);
	await expect(button(page, "Play")).toBeVisible();
}

export async function readFor(page: Page, time: string) {
	await button(page, "Play").click();
	await expect(button(page, "Pause")).toBeVisible();
	await page.clock.fastForward(time);
	await button(page, "Pause").click();
	await expect(button(page, "Play")).toBeVisible();
}

export async function placeWord(page: Page): Promise<number> {
	const text = (await page.getByTestId("word-count").textContent()) ?? "";
	return Number(text.split("/")[0]?.replace(/[^\d]/g, ""));
}

/** Reads for three minutes, opens Check yourself and chooses Quiz me. */
export async function openQuiz(page: Page) {
	await open(page);
	await readFor(page, "03:10");
	await check(page).click();
	await choice(page, "Quiz me").click();
}

/** Leaves Quiz me and comes back, so it looks at the plan and the usage afresh. */
export async function again(page: Page) {
	await choice(page, "Type it").click();
	await choice(page, "Quiz me").click();
}

export async function answerAll(page: Page, right = 3) {
	const questions = page.getByTestId("quiz-question");
	await expect(questions).toHaveCount(5);
	for (let i = 0; i < 5; i++) {
		await questions
			.nth(i)
			.getByRole("radio")
			.nth(i < right ? 0 : 1)
			.check();
	}
	await inPanel(page, "See my result").click();
}

/** The word number a proving sentence starts at, from its own marker. */
export const wordOf = (evidence: string) => {
	const [, p, s] = /p(\d+)s(\d+)/.exec(evidence) ?? [];
	return Number(p) * 105 + Number(s) * 15 + 1;
};

export const visibleMotion = (page: Page) =>
	panel(page).evaluate(
		(el) =>
			el
				.getAnimations({ subtree: true })
				.filter((each) => Number(each.effect?.getComputedTiming().duration) > 1)
				.length,
	);

/** The proving sentences the stand-in picks from a passage, in order. */
export function sentencesOfPicks(passage: string) {
	const found = sentencesOf(passage);
	return [0, 3, 10, 17, found.length - 1].map((at) => found[at] ?? "");
}

/** What the page posts to /api/e, kept as it arrives. */
export type Sent = { event: string; properties: Record<string, unknown> };

/** Collects what the page sends to analytics. Nothing leaves the page. */
export async function captureEvents(page: Page): Promise<Sent[]> {
	const sent: Sent[] = [];
	await page.route("**/api/e", async (route) => {
		sent.push(...(route.request().postDataJSON() as { events: Sent[] }).events);
		await route.fulfill({ status: 204 });
	});
	return sent;
}

/** The events of one name, without the experiment flags every client event carries. */
export const eventsNamed = (sent: Sent[], name: string) =>
	sent
		.filter(({ event }) => event === name)
		.map(({ properties }) =>
			Object.fromEntries(
				Object.entries(properties).filter(([key]) => !key.startsWith("exp_")),
			),
		);

async function readStore<T>(
	page: Page,
	database: string,
	store: string,
): Promise<T[]> {
	return page.evaluate(
		async ([name, table]) => {
			const db = await new Promise<IDBDatabase | undefined>((resolve) => {
				const request = indexedDB.open(name as string);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => resolve(undefined);
			});
			if (!db) return [];
			if (!db.objectStoreNames.contains(table as string)) {
				db.close();
				return [];
			}
			const rows = await new Promise<unknown[]>((resolve, reject) => {
				const request = db
					.transaction(table as string)
					.objectStore(table as string)
					.getAll();
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			db.close();
			return rows;
		},
		[database, store],
	) as Promise<T[]>;
}

export type StoredResult = {
	kind: string;
	scores: Record<string, number>;
};

/** Every Training result in the Library's database. */
export const storedResults = (page: Page) =>
	readStore<StoredResult>(page, "speeedy-library", "trainingResults");

/** Every item in the AI cache's own database. */
export const storedQuizzes = (page: Page) =>
	readStore<{ id: string; kind: string; contentHash: string; data: unknown }>(
		page,
		"speeedy-ai-cache",
		"items",
	);

/** Every database this page's origin holds. */
export const databaseNames = (page: Page) =>
	page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
