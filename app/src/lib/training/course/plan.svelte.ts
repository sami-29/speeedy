import { readFeature } from "@speeedy/contracts";
import type { Lesson } from "./lessons.ts";

// Each visit checks afresh. Keep the answer for the life of an open Lesson
// so a change of plan can't interrupt a run.
export class CoursePlan {
	access = $state<boolean | null>();

	allows(lesson: Lesson) {
		return !lesson.needsPlus || this.access === true;
	}

	async check() {
		this.access = undefined;
		this.access = await readFeature(fetch, "course");
	}
}
