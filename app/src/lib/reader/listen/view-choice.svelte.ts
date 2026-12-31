import type { ListenViewChoice } from "./prefs.ts";

/**
 * The view Listen shows now, for the reader shell: its settings panel lists what applies to
 * it. Listen writes it as it opens and whenever the reader changes view; what is kept on the
 * device is in Listen's preferences (`prefs.ts`).
 */
export const listenView = $state<{
	current: ListenViewChoice;
	/** The view the Voice button asks the next Listen to open on. Listen clears it as it opens. */
	asked?: ListenViewChoice | undefined;
}>({
	current: "fulltext",
});
