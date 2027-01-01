import type { HousePromotion } from "./promotions.ts";

// Only the maker's own projects. Keep each id stable so a dismissal lasts.
export const projects: readonly HousePromotion[] = [
	{
		id: "samdev",
		name: "SamDev",
		text: "I build websites and custom software for small businesses, at a fixed price.",
		link: "https://samibentaleb.com/",
	},
	{
		id: "dockmule",
		name: "Dockmule",
		text: "Month-end billing for small 3PL warehouses: rate cards in, invoices with every line explained.",
		link: "https://dockmule.samibentaleb.com/",
	},
];
