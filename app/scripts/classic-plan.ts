// Where Speeedy Classic (the frozen 1.x app, the `classic` workspace package) goes in the site,
// and when its build is out of date. Used by `scripts/include-classic.ts`.

/**
 * Classic's build is copied here before `vite build`, so SvelteKit serves it from the static
 * folder in dev, preview and the production build alike. The folder is not committed.
 */
export const CLASSIC_STATIC_DIRECTORY = "static/classic";

/**
 * Whether Classic has to be built (again) before it is copied into the site: its build is
 * missing, or older than the newest file it is built from. Both are modification times in ms.
 */
export function classicNeedsBuild(
	builtAt: number | undefined,
	sourcesChangedAt: number,
): boolean {
	return builtAt === undefined || builtAt < sourcesChangedAt;
}
