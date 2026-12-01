// Speeedy's version, from the root package.json at build time (see vite.config.ts). Feedback
// carries it, so a report says which build it is about.

declare const __SPEEEDY_VERSION__: string | undefined;

export const APP_VERSION =
	typeof __SPEEEDY_VERSION__ === "string" ? __SPEEEDY_VERSION__ : "dev";
