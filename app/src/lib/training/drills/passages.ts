import type { BenchmarkPassage } from "../benchmark/passages.ts";

/** A built-in passage with its comprehension questions. */
export type Passage = BenchmarkPassage;

/**
 * The drills' own passages: shorter than the Benchmark's and never the same ones, so
 * practising does not teach the test.
 */
export const DRILL_PASSAGES: readonly Passage[] = [
	{
		id: "rising-bread",
		title: "Why Bread Rises",
		text: `A lump of dough left on a warm counter will slowly swell to twice its size. The work is done by yeast, a single-celled fungus. Yeast feeds on the sugars in flour and gives off two things as it goes: carbon dioxide gas and alcohol. The gas is what makes the dough rise.

Gas alone would simply escape. What holds it in is gluten, a stretchy network that forms when two proteins in wheat flour meet water. Kneading pushes and folds the dough so that the strands of gluten line up and link together. A well kneaded dough traps the gas in thousands of small pockets, much as a balloon holds air.

Temperature changes the pace. In a warm kitchen yeast works quickly, while in a refrigerator it slows to a crawl. Many bakers use this on purpose and let their dough rise overnight in the cold, which gives more time for flavour to develop.

In the oven the pockets of gas expand with the heat, and the loaf grows once more during the first minutes of baking. This last push is called oven spring. Soon afterwards the yeast dies, the proteins and starches set, and the shape of the loaf is fixed. Most of the alcohol evaporates. The holes you see in a slice of bread are the pockets where the gas was held.`,
		questions: [
			{
				q: "What is yeast?",
				options: [
					"A single-celled fungus",
					"A protein in wheat",
					"A kind of sugar",
					"A gas",
				],
				correct: 0,
			},
			{
				q: "Which gas makes the dough rise?",
				options: ["Oxygen", "Nitrogen", "Carbon dioxide", "Hydrogen"],
				correct: 2,
			},
			{
				q: "What holds the gas in the dough?",
				options: [
					"A crust that forms on top",
					"A network of gluten",
					"The alcohol",
					"Salt",
				],
				correct: 1,
			},
			{
				q: "Why do many bakers let dough rise in the cold overnight?",
				options: [
					"To kill the yeast",
					"To use less flour",
					"To give flavour more time to develop",
					"To avoid kneading",
				],
				correct: 2,
			},
			{
				q: "What is the last push of rising in the oven called?",
				options: ["Proofing", "Oven spring", "Kneading", "Setting"],
				correct: 1,
			},
		],
	},
	{
		id: "lighthouse-lens",
		title: "The Lighthouse Lens",
		text: `For centuries a lighthouse was only as good as the fire or lamp inside it, and much of that light was wasted. It spilled upward into the sky and downward onto the rocks, where no sailor would ever see it. Mirrors helped a little, but they tarnished and soaked up much of the glow.

In the early 1820s the French physicist Augustin-Jean Fresnel offered a better answer. A thick glass lens can bend light into a beam, but a lens large enough for a lighthouse would be enormously heavy, and the thick glass would swallow light. Fresnel saw that the bending happens at the surfaces of a lens, not in its middle. He kept the curved surfaces and removed most of the glass behind them, building the lens from rings stepped one inside another.

The result was far lighter and thinner, and it gathered much more of the light into a beam that could be seen from many miles away. One of the first was installed in 1823 at Cordouan, at the mouth of the Gironde estuary in France.

Lenses were made in several sizes, called orders, with the first order the largest. By turning panels of glass around the lamp, keepers could also give each lighthouse its own pattern of flashes, so that a captain could tell one stretch of coast from another at night. The same stepped design is still found today in car headlights and stage lamps.`,
		questions: [
			{
				q: "Who designed the new kind of lighthouse lens?",
				options: [
					"Augustin-Jean Fresnel",
					"Louis Pasteur",
					"Isaac Newton",
					"André-Marie Ampère",
				],
				correct: 0,
			},
			{
				q: "What was the problem with one large, thick glass lens?",
				options: [
					"It could not bend light",
					"It would be very heavy and swallow light",
					"It would melt in the rain",
					"It could only be used by day",
				],
				correct: 1,
			},
			{
				q: "How did Fresnel make the lens thinner?",
				options: [
					"He used polished metal instead of glass",
					"He made the lens much smaller",
					"He kept the curved surfaces as stepped rings and removed glass",
					"He filled the lens with water",
				],
				correct: 2,
			},
			{
				q: "Which order of lens was the largest?",
				options: ["The first", "The third", "The fifth", "The tenth"],
				correct: 0,
			},
			{
				q: "Why did lighthouses have their own patterns of flashes?",
				options: [
					"To save oil",
					"So a captain could tell which coast it was",
					"To warn of storms",
					"To keep the glass cool",
				],
				correct: 1,
			},
		],
	},
	{
		id: "bee-dances",
		title: "The Dance of the Honeybee",
		text: `When a honeybee finds a good patch of flowers, she does not keep it to herself. Back in the dark of the hive she dances on the upright wall of comb, and the bees around her follow her movements to learn where to go.

The Austrian scientist Karl von Frisch spent years working out what the dances mean. For food close to the hive, a bee performs a round dance, circling one way and then the other. It tells her sisters that food is near, without giving much sense of direction.

For food farther away she performs the waggle dance. She runs in a straight line while shaking her body from side to side, then loops back to the start and does it again. The angle of the straight run carries the direction. Straight up the comb stands for the direction of the sun. A run angled to the right of straight up means the flowers lie that many degrees to the right of the sun.

The length of the run carries the distance: the longer the waggle lasts, the farther the food. Bees can allow for the sun moving across the sky, and can find it even when part of it is hidden by cloud, using patterns of light in the blue sky. In 1973 von Frisch shared a Nobel Prize with Konrad Lorenz and Nikolaas Tinbergen for work on animal behaviour.`,
		questions: [
			{
				q: "Where does the bee dance?",
				options: [
					"On the flowers",
					"On the upright comb inside the hive",
					"In the air above the hive",
					"On the ground outside",
				],
				correct: 1,
			},
			{
				q: "Which dance is used for food close to the hive?",
				options: [
					"The waggle dance",
					"The zigzag dance",
					"The round dance",
					"The spiral dance",
				],
				correct: 2,
			},
			{
				q: "In the waggle dance, what does straight up the comb stand for?",
				options: [
					"The direction of the sun",
					"North",
					"The direction of the wind",
					"The way to the nearest water",
				],
				correct: 0,
			},
			{
				q: "How does a bee show that the food is farther away?",
				options: [
					"By dancing faster",
					"By waggling for longer",
					"By humming more loudly",
					"By dancing higher on the comb",
				],
				correct: 1,
			},
			{
				q: "Which scientist worked out what the dances mean?",
				options: [
					"Charles Darwin",
					"Karl von Frisch",
					"Gregor Mendel",
					"Jane Goodall",
				],
				correct: 1,
			},
		],
	},
	{
		id: "length-of-a-metre",
		title: "The Length of a Metre",
		text: `Before the metric system, a measure of length could change from one town to the next. A merchant who bought cloth in one market might find it came up short in another. In the 1790s French scholars set out to fix a unit that belonged to no town and no king, but to the Earth itself.

They defined the metre as one ten-millionth of the distance from the North Pole to the equator, measured along the line through Paris. Nobody could walk that whole distance with a ruler, so two astronomers, Delambre and Méchain, surveyed part of it, from Dunkirk down to Barcelona, and the rest was calculated. The work took about seven years, through war and revolution.

The survey was slightly off, but the metre was kept. In 1889 it was given a new home in a bar of platinum and iridium, stored near Paris, with copies sent to other countries. A bar can be scratched, and it can only be in one place, so scientists looked for something that any good laboratory could reproduce.

In 1960 the metre was tied to the wavelength of an orange light given off by krypton atoms. Then in 1983 it was redefined again, as the distance light travels in a vacuum in one part in 299,792,458 of a second. Today the metre rests on the speed of light and on the way we measure time.`,
		questions: [
			{
				q: "What was the metre first based on?",
				options: [
					"The length of a king's arm",
					"The distance from the North Pole to the equator",
					"The height of a building in Paris",
					"The swing of a clock",
				],
				correct: 1,
			},
			{
				q: "Between which two cities did the astronomers survey?",
				options: [
					"Paris and Rome",
					"London and Madrid",
					"Dunkirk and Barcelona",
					"Lyon and Berlin",
				],
				correct: 2,
			},
			{
				q: "What was the bar of 1889 made of?",
				options: [
					"Bronze",
					"Steel and nickel",
					"Pure gold",
					"Platinum and iridium",
				],
				correct: 3,
			},
			{
				q: "Why did scientists want to replace the bar?",
				options: [
					"It was too long to carry",
					"It could be damaged and was only in one place",
					"It was too cheap to be trusted",
					"France would not share its copies",
				],
				correct: 1,
			},
			{
				q: "What defines the metre since 1983?",
				options: [
					"The wavelength of krypton light",
					"The distance light travels in a set fraction of a second",
					"The size of the Earth",
					"A bar kept near Paris",
				],
				correct: 1,
			},
		],
	},
];
