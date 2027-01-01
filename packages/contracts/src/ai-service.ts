/**
 * The Worker's AI service (ticket 116) as the app calls it (Quiz me in ticket 117, Catch me up
 * in ticket 120): its paths, what it answers, and one stable error code per reason it refuses,
 * so the app can word each one differently.
 */
import type { QuizQuestion } from "./ai-quiz.ts";

export const AI_QUIZ_PATH = "/api/ai/quiz";
export const AI_REMINDER_PATH = "/api/ai/reminder";
export const AI_USAGE_PATH = "/api/ai/usage";
export const AI_PERMISSION_PATH = "/api/ai/permission";

/** What an AI action makes. Quizzes and reminders share one monthly limit. */
export const AI_KINDS = ["quiz", "reminder"] as const;
export type AiKind = (typeof AI_KINDS)[number];

/** Current permission notice version per AI feature. Changing a notice bumps its version so readers are asked again. */
export const AI_NOTICE_VERSION = {
	quiz: "2027-01-01-quiz-v1",
	reminder: "2027-01-01-reminder-v1",
} as const satisfies Record<AiKind, string>;

/** Machine-readable provenance mark for AI-generated output (EU AI Act Art. 50(2)). */
export const AI_PROVENANCE_SCHEMA =
	"https://speeedy.app/schemas/ai-provenance/v1" as const;

export type AiProvenance = {
	schema: typeof AI_PROVENANCE_SCHEMA;
	aiGenerated: true;
	kind: AiKind;
	generator: "speeedy";
	model: string;
	generatedAt: string;
	generatedFields: readonly string[];
	quotedFields: readonly string[];
};

/** The most text one request may send, in UTF-16 code units (JavaScript's `length`). */
export const AI_MAX_TEXT_CHARS = 50_000;

/**
 * The languages AI actions accept, as `normalizeLanguageTag` gives them. Each one is added
 * only after it passes the model test.
 */
export const AI_LANGUAGES = ["en"] as const;

/**
 * Why an AI request was refused or failed, one code each, with its HTTP status. A failed or
 * refused request never uses up an action.
 */
export const AI_ERRORS = {
	/** Same-site guard: not JSON, or sent from another site. */
	unsupported_media_type: 415,
	cross_site: 403,
	signed_out: 401,
	/** The Account has no Plus. */
	plus_required: 403,
	/** The Account has not confirmed 18 or older. */
	adult_required: 403,
	/** The Account has not granted current permission for this AI feature. */
	ai_consent_required: 403,
	/** Permission changed elsewhere since the notice was loaded; reload and ask again. */
	ai_permission_stale: 409,
	/** The owner switched AI off, or the Worker has no key for the AI service. */
	ai_unavailable: 503,
	/** Not a passage and a language. */
	bad_request: 400,
	/** More than AI_MAX_TEXT_CHARS of text. */
	text_too_long: 413,
	/** A language not in AI_LANGUAGES. */
	language_unsupported: 422,
	/** This period's AI actions are used up; more arrive at `resetsAt`. */
	ai_limit_reached: 429,
	/** Failed attempts are capped separately. The response includes resetsAt. */
	ai_failure_limit: 429,
	/** Two requests from this Account are already running. */
	too_many_in_flight: 429,
	/** Too many requests in a short time (per-Account burst or per-address rate limit). */
	rate_limited: 429,
	/** Speeedy's monthly AI budget (or its free half) is spent until next month. */
	ai_budget_paused: 503,
	/** The AI service failed, or its answer failed the rules twice. */
	ai_failed: 502,
	/** The AI service took too long. */
	ai_timeout: 504,
} as const;
export type AiErrorCode = keyof typeof AI_ERRORS;

export const isAiErrorCode = (value: unknown): value is AiErrorCode =>
	typeof value === "string" && Object.hasOwn(AI_ERRORS, value);

/**
 * Whether AI can be used right now: `on`, switched `off` by the owner (or no key), or
 * `paused` because this month's budget is spent.
 */
export type AiState = "on" | "off" | "paused";

/** Whether an Account's AI allowance resets each UTC day (free) or each month (Plus). */
export const AI_PERIODS = ["day", "month"] as const;
export type AiPeriod = (typeof AI_PERIODS)[number];

/** `GET /api/ai/usage`, and the `usage` of every answer that made something. */
export type AiUsage = {
	/** Actions used in the current period, the ones running now included. */
	used: number;
	limit: number;
	/** Whether the limit is per UTC day or per month. */
	period: AiPeriod;
	/** When the period's actions come back (epoch ms), or null when no date is known. */
	resetsAt: number | null;
	state: AiState;
	/** The signed-in Account this usage and permission state belongs to. */
	accountId: string;
	/** Whether this Account has confirmed 18 or older. */
	adult: boolean;
	/** Whether this Account has granted permission for the current notice version. */
	permission: boolean;
	/** Monotonic revision of this feature's permission row (0 when no row exists yet). */
	permissionRevision: number;
};

export type ReminderAnswer = {
	reminder: string;
	provenance: AiProvenance;
	usage: AiUsage;
};
/** `POST /api/ai/quiz` with `{ passage, language }`: five questions that passed every rule. */
export type QuizAnswer = {
	questions: QuizQuestion[];
	provenance: AiProvenance;
	usage: AiUsage;
};

/** Why a reader threw a question out of their score. Only this is sent, never the question. */
export const BAD_QUESTION_REASONS = [
	"wrong_answer",
	"unclear",
	"not_in_text",
] as const;
export type BadQuestionReason = (typeof BAD_QUESTION_REASONS)[number];

/** How much of a finished quiz was right, as a band: never the exact count. */
export const QUIZ_SCORE_BANDS = ["0-40", "41-79", "80-99", "100"] as const;
export type QuizScoreBand = (typeof QUIZ_SCORE_BANDS)[number];

/** The outcomes the `ai_action` event carries: counts only, never text. */
export const AI_OUTCOMES = [
	"ok",
	"disabled",
	"bad_request",
	"quota_exceeded",
	"too_many_in_flight",
	"rate_limited",
	"budget_paused",
	"bad_answer",
	"timeout",
	"upstream_error",
	"cancelled",
] as const;
export type AiOutcome = (typeof AI_OUTCOMES)[number];
