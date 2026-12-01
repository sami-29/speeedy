import { readPlan, snapshotHasFeature } from "@speeedy/contracts";
import { deviceStorage } from "#lib/device-storage.ts";
import { library } from "#lib/library/instance.ts";
import { trackEvent } from "#lib/telemetry.ts";
import { voiceRating } from "#lib/voice/rating.ts";
import { createSurveys, type Surveys } from "./controller.ts";

let shared: Surveys | undefined;

/** The one set of micro-surveys of this page. In the browser only. */
export function surveys(): Surveys {
	shared ??= createSurveys({
		storage: deviceStorage(),
		sessions: () => library().sessions(),
		plus: () =>
			readPlan((path) => fetch(path)).then((plan) =>
				snapshotHasFeature(plan, "sync"),
			),
		track: (event, properties) => trackEvent(event, properties as never),
	});
	return shared;
}

/** Notes that the on-device voice was heard, which makes its rating due. */
export function startSurveys(): () => void {
	return voiceRating().subscribe(() => surveys().heardVoice());
}
