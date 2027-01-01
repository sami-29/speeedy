import {
	AI_MAX_TEXT_CHARS,
	AI_NOTICE_VERSION,
	AI_PERIODS,
	AI_PERMISSION_PATH,
	AI_PROVENANCE_SCHEMA,
	AI_QUIZ_PATH,
	AI_REMINDER_PATH,
	AI_USAGE_PATH,
	type AiErrorCode,
	type AiKind,
	type AiPeriod,
	type AiProvenance,
	type AiState,
	type AiUsage,
	isAiErrorCode,
	isReminder,
	QUIZ_QUESTIONS_KEPT,
	type QuizAnswer,
	type QuizQuestion,
	type ReminderAnswer,
} from "@speeedy/contracts";
import { isRecord } from "../device-storage.ts";
import { aiPermissionChanged } from "./prefs.ts";

/** Why a request gave nothing: a code from the Worker, or what the device saw. */
export type Failure = AiErrorCode | "offline" | "cancelled" | "unknown";
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: Failure };

const isAbort = (error: unknown) =>
	error instanceof DOMException && error.name === "AbortError";

async function ask<T>(
	fetcher: typeof fetch,
	path: string,
	init: RequestInit,
	read: (body: unknown) => T | undefined,
): Promise<Outcome<T>> {
	let response: Response;
	try {
		response = await fetcher(path, init);
	} catch (error) {
		return {
			ok: false,
			error: init.signal?.aborted || isAbort(error) ? "cancelled" : "offline",
		};
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		body = undefined;
	}
	if (init.signal?.aborted) return { ok: false, error: "cancelled" };
	if (!response.ok) {
		const code = isRecord(body) ? body.error : undefined;
		return { ok: false, error: isAiErrorCode(code) ? code : "unknown" };
	}
	const value = read(body);
	return value === undefined
		? { ok: false, error: "unknown" }
		: { ok: true, value };
}

const STATES: readonly AiState[] = ["on", "off", "paused"];
const count = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

function readUsage(body: unknown): AiUsage | undefined {
	if (!isRecord(body)) return undefined;
	const {
		used,
		limit,
		period,
		resetsAt,
		state,
		accountId,
		adult,
		permission,
		permissionRevision,
	} = body;
	if (!count(used) || !count(limit)) return undefined;
	if (!AI_PERIODS.includes(period as AiPeriod)) return undefined;
	if (resetsAt !== null && !count(resetsAt)) return undefined;
	if (!STATES.includes(state as AiState)) return undefined;
	if (typeof accountId !== "string" || accountId.length === 0) return undefined;
	if (typeof adult !== "boolean" || typeof permission !== "boolean")
		return undefined;
	if (!count(permissionRevision) || !Number.isSafeInteger(permissionRevision))
		return undefined;
	return {
		used,
		limit,
		period: period as AiPeriod,
		resetsAt,
		state: state as AiState,
		accountId,
		adult,
		permission,
		permissionRevision,
	};
}

const stringArray = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** Machine-readable origin mark from the Worker or local cache, or undefined if damaged. */
export function readProvenance(
	body: unknown,
	kind: AiKind,
): AiProvenance | undefined {
	if (!isRecord(body)) return undefined;
	const {
		schema,
		aiGenerated,
		kind: bodyKind,
		generator,
		model,
		generatedAt,
		generatedFields,
		quotedFields,
	} = body;
	if (
		schema !== AI_PROVENANCE_SCHEMA ||
		aiGenerated !== true ||
		bodyKind !== kind ||
		generator !== "speeedy" ||
		typeof model !== "string" ||
		model.length === 0 ||
		typeof generatedAt !== "string" ||
		generatedAt.length === 0 ||
		!stringArray(generatedFields) ||
		!stringArray(quotedFields)
	)
		return undefined;
	return {
		schema,
		aiGenerated,
		kind,
		generator,
		model,
		generatedAt,
		generatedFields: [...generatedFields],
		quotedFields: [...quotedFields],
	};
}

/** A question as the Worker sends it and the cache keeps it, or nothing when it is not one. */
export function readQuestion(body: unknown): QuizQuestion | undefined {
	if (!isRecord(body)) return undefined;
	const { q, options, answer, evidence } = body;
	if (typeof q !== "string" || typeof evidence !== "string") return undefined;
	if (
		!Array.isArray(options) ||
		options.length !== 4 ||
		!options.every((option) => typeof option === "string")
	)
		return undefined;
	if (answer !== 0 && answer !== 1 && answer !== 2 && answer !== 3)
		return undefined;
	return {
		q,
		options: options as QuizQuestion["options"],
		answer,
		evidence,
	};
}

function readQuiz(body: unknown): QuizAnswer | undefined {
	if (!isRecord(body) || !Array.isArray(body.questions)) return undefined;
	if (body.questions.length !== QUIZ_QUESTIONS_KEPT) return undefined;
	const questions = body.questions.map(readQuestion);
	const usage = readUsage(body.usage);
	const provenance = readProvenance(body.provenance, "quiz");
	if (
		!usage ||
		!provenance ||
		questions.some((question) => question === undefined)
	)
		return undefined;
	return { questions: questions as QuizQuestion[], provenance, usage };
}

/**
 * The current period's AI actions, state, 18+ confirmation and permission. It sends nothing
 * the reader wrote, so it may run before they have said yes.
 */
export function readAiUsage(
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
	kind?: AiKind,
): Promise<Outcome<AiUsage>> {
	const path = kind ? `${AI_USAGE_PATH}?kind=${kind}` : AI_USAGE_PATH;
	return ask(fetcher, path, { signal, credentials: "same-origin" }, readUsage);
}

/** Records per-Account, per-feature permission on the server (and optionally 18+ confirmation). */
export async function grantAiPermission(
	kind: AiKind,
	options: { accountId: string; revision: number; adult?: boolean },
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<Outcome<number>> {
	const payload = options.adult
		? {
				kind,
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION[kind],
				accountId: options.accountId,
				revision: options.revision,
				adult: true,
			}
		: {
				kind,
				state: "granted",
				noticeVersion: AI_NOTICE_VERSION[kind],
				accountId: options.accountId,
				revision: options.revision,
			};
	const result = await ask(
		fetcher,
		AI_PERMISSION_PATH,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(payload),
			credentials: "same-origin",
			signal,
		},
		(body) => {
			if (!isRecord(body) || body.ok !== true) return undefined;
			return count(body.revision) && Number.isSafeInteger(body.revision)
				? body.revision
				: options.revision + 1;
		},
	);
	if (result.ok) aiPermissionChanged();
	return result;
}

/** Withdraws server-side AI permission for one feature or all features, and notifies open tabs. */
export async function withdrawAiPermission(
	kind: AiKind | "all" = "all",
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<Outcome<true>> {
	const result = await ask(
		fetcher,
		AI_PERMISSION_PATH,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ kind, state: "withdrawn" }),
			credentials: "same-origin",
			signal,
		},
		(body) => (isRecord(body) && body.ok === true ? true : undefined),
	);
	if (result.ok) aiPermissionChanged();
	return result;
}

type Input = { passage: string; language: string };

/** Only the passage and its language leave the device. */
async function post<T>(
	path: string,
	{ passage, language }: Input,
	read: (body: unknown) => T | undefined,
	fetcher: typeof fetch,
	signal?: AbortSignal,
): Promise<Outcome<T>> {
	if (passage.length > AI_MAX_TEXT_CHARS)
		return { ok: false, error: "text_too_long" };
	return ask(
		fetcher,
		path,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passage, language }),
			credentials: "same-origin",
			signal,
		},
		read,
	);
}

export function makeQuiz(
	input: Input,
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<Outcome<QuizAnswer>> {
	return post(AI_QUIZ_PATH, input, readQuiz, fetcher, signal);
}

export function makeReminder(
	input: Input,
	fetcher: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<Outcome<ReminderAnswer>> {
	return post(
		AI_REMINDER_PATH,
		input,
		(body) => {
			if (!isRecord(body) || !isReminder(body.reminder, input.passage)) return;
			const usage = readUsage(body.usage);
			const provenance = readProvenance(body.provenance, "reminder");
			if (usage && provenance)
				return { usage, provenance, reminder: body.reminder };
		},
		fetcher,
		signal,
	);
}

const date = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
});

/** The day more actions arrive, in UTC as Voice Hours show theirs, or nothing. */
export function resetDate(resetsAt: number | null): string | undefined {
	if (resetsAt === null || !Number.isFinite(resetsAt)) return undefined;
	return date.format(resetsAt);
}

/** The daily reset time (00:00 UTC), formatted in the reader's own local time zone. */
export function resetTime(
	resetsAt: number | null,
	locale?: string,
	timeZone?: string,
): string | undefined {
	if (resetsAt === null || !Number.isFinite(resetsAt)) return undefined;
	return new Intl.DateTimeFormat(locale, {
		timeStyle: "short",
		...(timeZone ? { timeZone } : {}),
	}).format(resetsAt);
}

/** What the counter allows: ready to use, or why not. */
export type Allowance = "open" | "limit" | "off" | "paused" | "no_plan";

export function usageBlocks(usage: AiUsage): Allowance {
	if (usage.state === "off") return "off";
	if (usage.state === "paused") return "paused";
	if (usage.limit <= 0) return "no_plan";
	return usage.used >= usage.limit ? "limit" : "open";
}
