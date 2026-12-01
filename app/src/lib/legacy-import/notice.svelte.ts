import { deviceStorage } from "../device-storage.ts";
import { startLegacyImport } from "./start.ts";
import { dismissNotice, loadLegacyState, noticeVisible } from "./state.ts";

/**
 * The one-time 2.0 notice for a reader who came from 1.x. It shows once the import has
 * run and found 1.x data, on every page, until the reader dismisses it for good.
 */
class LegacyNotice {
	visible = $state(false);
	/** Documents that came across, 0 when only the settings did. */
	brought = $state(0);

	async start(reloadForSettings: boolean) {
		const outcome = await startLegacyImport();
		// A page that already read the saved settings shows the old ones until it reloads.
		if (reloadForSettings && outcome?.result?.settingsCarried) {
			location.reload();
			return;
		}
		const state = loadLegacyState(deviceStorage());
		this.brought = state.brought;
		this.visible = noticeVisible(state);
	}

	dismiss() {
		dismissNotice(deviceStorage());
		this.visible = false;
	}
}

export const legacyNotice = new LegacyNotice();
