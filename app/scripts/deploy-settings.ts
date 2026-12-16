// The settings `pnpm deploy:app` builds with, read from the root `.env.deploy`.
import { parseEnv } from "node:util";

const ORIGINS = "SPEEEDY_EXTENSION_ORIGINS";

export const DEPLOY_SETTINGS = [
	ORIGINS,
	"SPEEEDY_CLASSIC_RETIREMENT_DATE",
	"POSTHOG_CLI_API_KEY",
	"POSTHOG_CLI_PROJECT_ID",
] as const;

/**
 * The build's environment: the shell's, with the four settings taken from the file alone, so
 * a value left over in the shell never ships. `report` names each one and never its value.
 */
export function deploySettings(
	file: string,
	shell: Record<string, string | undefined>,
	options: { withoutExtensions?: boolean } = {},
): {
	env: Record<string, string | undefined>;
	report: string[];
	origins: string[];
} {
	const values = parseEnv(file);
	const env = { ...shell };
	const report = DEPLOY_SETTINGS.map((name) => {
		delete env[name];
		const value = values[name]?.trim();
		if (value) env[name] = value;
		return `${name}: ${value ? "set" : "not set"}`;
	});
	const origins = (env[ORIGINS] ?? "")
		.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean);
	if (origins.length === 0 && !options.withoutExtensions) {
		throw new Error(
			`${ORIGINS} is not set in .env.deploy, so the Library would trust no extension. Set it, or pass --without-extensions to deploy that way on purpose.`,
		);
	}
	return { env, report, origins };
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
