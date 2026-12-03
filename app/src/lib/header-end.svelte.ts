import type { Snippet } from "svelte";

/**
 * What the app adds at the end of the shared header: the avatar. The (app) layout fills it
 * and empties it, so a public page never loads the profile behind it.
 */
class HeaderEnd {
	snippet = $state.raw<Snippet>();
}

export const headerEnd = new HeaderEnd();
