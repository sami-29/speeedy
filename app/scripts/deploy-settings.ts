// The settings `pnpm deploy:app` builds with, read from the root `.env.deploy`.
import { parseEnv } from "node:util";
// plans.ts and config.ts have no imports, so Node can load them straight from source.
import { FEATURES, LIMIT_NAMES } from "../../packages/contracts/src/plans.ts";
import { parseTrustedOrigins } from "../src/lib/launcher/config.ts";

const ORIGINS = "SPEEEDY_EXTENSION_ORIGINS";
/** The settings that upload source maps to PostHog during the app build. */
const POSTHOG = ["POSTHOG_CLI_API_KEY", "POSTHOG_CLI_PROJECT_ID"];

export const DEPLOY_SETTINGS = [
	ORIGINS,
	"SPEEEDY_CLASSIC_RETIREMENT_DATE",
	...POSTHOG,
] as const;

/**
 * The build's environment: the shell's, with the four settings taken from the file alone, so
 * a value left over in the shell never ships. `report` names each one and never its value. A
 * dry run leaves the PostHog settings out, so its build uploads nothing. `stop` says why the
 * deploy must not go on; the report is complete either way, so it can be printed first.
 */
export function deploySettings(
	file: string,
	shell: Record<string, string | undefined>,
	options: { withoutExtensions?: boolean; dryRun?: boolean } = {},
): {
	env: Record<string, string | undefined>;
	report: string[];
	origins: string[];
	stop?: string;
} {
	const values = parseEnv(file);
	const env = { ...shell };
	// Playwright's build swaps in a test project with this (see vite.config.ts).
	delete env.SPEEEDY_E2E_PROJECTS;
	const report = DEPLOY_SETTINGS.map((name) => {
		delete env[name];
		const value = values[name]?.trim();
		if (!value) return `${name}: not set`;
		if (options.dryRun && POSTHOG.includes(name))
			return `${name}: set, left out of the dry run`;
		env[name] = value;
		return `${name}: set`;
	});
	const entries = (env[ORIGINS] ?? "")
		.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean);
	// The Library keeps only the entries it can read (`parseTrustedOrigins`), so one it would
	// drop has to stop the deploy here: the build check below only sees what was written.
	const origins = parseTrustedOrigins(env[ORIGINS]);
	const dropped = entries.flatMap((entry, index) =>
		origins.includes(entry) ? [] : [index + 1],
	);
	let stop: string | undefined;
	if (dropped.length > 0) {
		stop = `${ORIGINS} has entries the Library would drop (entry ${dropped.join(", ")} of ${entries.length}). Each must be chrome-extension://<32 letters a-p>, ask: before one, or moz-extension://*.`;
	} else if (origins.length === 0 && !options.withoutExtensions) {
		stop = `${ORIGINS} is not set in .env.deploy, so the Library would trust no extension. Set it, or pass --without-extensions to deploy that way on purpose.`;
	}
	return { env, report, origins, ...(stop ? { stop } : {}) };
}

/** The origins that none of the built chunks holds. */
export function originsMissingFrom(
	origins: string[],
	chunks: string[],
): string[] {
	return origins.filter(
		(origin) => !chunks.some((chunk) => chunk.includes(origin)),
	);
}

/**
 * What this build needs from the live Worker's `/api/plan` answer and does not find there.
 * The app refuses an answer that lacks any of it, so uploading ahead of the Worker would put
 * every Plus reader on the free plan.
 */
export function missingFromPlan(answer: unknown): string[] {
	const { features, limits } = (answer ?? {}) as Partial<
		Record<"features" | "limits", Record<string, unknown>>
	>;
	return [
		...FEATURES.filter((name) => typeof features?.[name] !== "boolean").map(
			(name) => `features.${name}`,
		),
		...LIMIT_NAMES.filter((name) => typeof limits?.[name] !== "number").map(
			(name) => `limits.${name}`,
		),
	];
}
