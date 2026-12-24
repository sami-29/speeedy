import { writable } from "svelte/store";
import { deviceStorage, readJson, writeJson } from "./device-storage.ts";

const KEY = "speeedy.show-promotions";
// The settings panel can open over an already finished session.
export const showPromotions = writable(readJson(deviceStorage(), KEY) === true);

export function setShowPromotions(value: boolean) {
	showPromotions.set(value);
	writeJson(deviceStorage(), KEY, value);
}
