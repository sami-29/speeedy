import type { HousePromotion } from "./promotions.ts";

// Only the maker's own projects. Keep each id stable so a dismissal lasts.
export const projects: readonly HousePromotion[] = [
	{
		id: "samdev",
		name: "SamDev",
		text: "I build websites and custom software for small businesses, at a fixed price.",
		link: "https://samibentaleb.com/",
	},
];
