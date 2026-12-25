import { writable } from "svelte/store";
import { deviceStorage, readJson, writeJson } from "./device-storage.ts";

const TIP_KEY = "speeedy.support-dismissed";
const dismissalKey = (id: string) => `speeedy.promotion-dismissed.${id}`;
const PREFERENCE_KEY = "speeedy.show-promotions";
// The settings panel can open over an already finished session.
export const showPromotions = writable(
	readJson(deviceStorage(), PREFERENCE_KEY) === true,
);

export function setShowPromotions(value: boolean) {
	showPromotions.set(value);
	writeJson(deviceStorage(), PREFERENCE_KEY, value);
}

export const tipDismissed = () => readJson(deviceStorage(), TIP_KEY) === 1;
export const dismissTip = () => writeJson(deviceStorage(), TIP_KEY, 1);

export const promotionDismissed = (id: string) =>
	readJson(deviceStorage(), dismissalKey(id)) === 1;
export const dismissPromotion = (id: string) =>
	writeJson(deviceStorage(), dismissalKey(id), 1);
