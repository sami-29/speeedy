import {
	isDashChar,
	isDoubleQuoteChar,
	isSingleQuoteChar,
	isWhitespaceChar,
} from "./characters.ts";

/**
 * One comparable unit of text. An ellipsis becomes three `.` units, so three dots and an
 * ellipsis line up in both directions; every other equivalence maps to one unit.
 */
export type CanonicalUnit = {
	unit: string;
	/** UTF-16 offset of the source character's start. */
	sourceStart: number;
	/** UTF-16 offset just past the source character. */
	sourceEnd: number;
};

/**
 * Straight quotes match curly ones, a hyphen matches any dash, three dots match an
 * ellipsis, any space matches any space, and everything else is itself, accents included.
 */
export function canonicalUnits(text: string): CanonicalUnit[] {
	const units: CanonicalUnit[] = [];
	let offset = 0;
	for (const char of text) {
		const sourceStart = offset;
		const sourceEnd = offset + char.length;
		offset = sourceEnd;
		if (isWhitespaceChar(char)) {
			units.push({ unit: " ", sourceStart, sourceEnd });
		} else if (char === "…") {
			for (let i = 0; i < 3; i++)
				units.push({ unit: ".", sourceStart, sourceEnd });
		} else if (isDashChar(char)) {
			units.push({ unit: "-", sourceStart, sourceEnd });
		} else if (isSingleQuoteChar(char)) {
			units.push({ unit: "'", sourceStart, sourceEnd });
		} else if (isDoubleQuoteChar(char)) {
			units.push({ unit: '"', sourceStart, sourceEnd });
		} else {
			units.push({ unit: char, sourceStart, sourceEnd });
		}
	}
	return units;
}

/** The text with every equivalence replaced by its canonical form. */
export function canonicalize(text: string): string {
	return canonicalUnits(text)
		.map((unit) => unit.unit)
		.join("");
}

/** Whether two stretches of text match under Retype's typing rules. */
export function textMatches(target: string, input: string): boolean {
	return canonicalize(target) === canonicalize(input);
}
