// Speeedy's version, from the root package.json at build time (see vite.config.ts). Feedback
// carries it, so a report says which build it is about.

declare const __SPEEEDY_VERSION__: string | undefined;
declare const __SPEEEDY_CHANGELOG_STAMP__: string | undefined;

export const APP_VERSION =
	typeof __SPEEEDY_VERSION__ === "string" ? __SPEEEDY_VERSION__ : "dev";

// A compact hash of CHANGELOG.md's top entry, from vite.config.ts. `dev` in unit tests.
export const CHANGELOG_STAMP =
	typeof __SPEEEDY_CHANGELOG_STAMP__ === "string"
		? __SPEEEDY_CHANGELOG_STAMP__
		: "dev";
