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
	/** Whole days since any fixed date: the projects take turns, a day each. */
	day: number;
}

export function chooseSupport(
	state: SupportState,
): "tip" | HousePromotion | null {
	if (state.surface === "twa" || state.plus === null) return null;
	if (state.plus && !state.optedIn) return null;
	if (!state.plus && state.place === "session" && !state.tipDismissed)
		return "tip";
	const open = state.promotions.filter(
		({ id }) => !state.dismissed.includes(id),
	);
	return open[state.day % open.length] ?? null;
}
