import type { Surface } from "@speeedy/contracts";

export interface HousePromotion {
	id: string;
	name: string;
	text: string;
	link: `https://${string}`;
}

interface SupportState {
	surface: Surface;
	place: "session" | "page";
	plus: boolean | null;
	optedIn: boolean;
	tipDismissed: boolean;
	dismissed: readonly string[];
	promotions: readonly HousePromotion[];
}

export function chooseSupport(
	state: SupportState,
): "tip" | HousePromotion | null {
	if (state.surface === "twa" || state.plus === null) return null;
	if (state.plus && !state.optedIn) return null;
	if (!state.plus && state.place === "session" && !state.tipDismissed)
		return "tip";
	return (
		state.promotions.find(({ id }) => !state.dismissed.includes(id)) ?? null
	);
}
