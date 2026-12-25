import { readFeature } from "@speeedy/contracts";
import { themeAccess } from "./saved-themes.ts";

/**
 * The one Plus check behind the Theme menu's Edit buttons and the Theme editor's Save, so the
 * two never disagree. `plus` is `undefined` until a check answers.
 */
class ThemePlan {
	plus = $state<boolean | null>();
	checking = $state(false);
	access = $derived(themeAccess(this.plus));

	async check() {
		this.checking = true;
		try {
			this.plus = await readFeature(fetch, "customThemes");
		} finally {
			this.checking = false;
		}
	}

	/** Back to unchecked, so nothing is allowed on an old answer while a new check runs. */
	forget() {
		this.plus = undefined;
	}
}

export const themePlan = new ThemePlan();
