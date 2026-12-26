import { lessons } from "#lib/training/course/lessons.ts";

export function entries() {
	return lessons
		.filter((row) => row.content)
		.map((row) => ({ lesson: String(row.number) }));
}
