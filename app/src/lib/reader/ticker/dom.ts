import type { Frame } from "@speeedy/engine";
import { createTrack, type Run, type Track, type TrackView } from "./track.ts";

/** Where the reading line crosses the band, as a share of its width. The stylesheet agrees. */
const LINE_AT = 0.35;
/** How far past each edge of the band the line is kept laid out, in pixels. */
const SPARE = 200;
/** Scripts that read from right to left. */
const RIGHT_TO_LEFT =
	/[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Whether the text's first letter is of a script read from right to left. */
function readsLeftward(frames: readonly Frame[]): boolean {
	for (const frame of frames.slice(0, 200)) {
		const letter = frame.text.match(/\p{L}/u)?.[0];
		if (letter) return RIGHT_TO_LEFT.test(letter);
	}
	return false;
}

export type TickerDom = {
	/** Put the point `progress` through Frame `index` on the reading line, and mark that Frame. */
	draw(index: number, progress: number): void;
	/** Lay the line out again: the face, the text's size or the band's width changed. */
	relayout(): void;
	dispose(): void;
};

type Placed = { element: HTMLElement; words: HTMLElement[]; run: Run };

const stateOf = (frame: number, current: number) =>
	frame < current ? "read" : frame === current ? "now" : "ahead";

/**
 * Draws the Timeline's Frames as one line inside `strip`, which sits on the reading line of
 * `band`. A run of words is read from the page once, when it is first needed. Moving along
 * the line after that only writes the strip's transform and the state of a word or two.
 */
export function renderTicker(
	band: HTMLElement,
	strip: HTMLElement,
	frames: () => readonly Frame[],
): TickerDom {
	let laid: readonly Frame[] | undefined;
	let track: Track | undefined;
	let leftward = false;
	const mounted = new Map<number, Placed>();
	let placed: TrackView["runs"] | undefined;
	let marked = -1;
	let last: [number, number] | undefined;

	const mount = (list: readonly Frame[], run: Run): Placed => {
		const found = mounted.get(run.start);
		if (found) return found;
		const element = document.createElement("div");
		element.className = "run";
		const words = list.slice(run.start, run.end).map((frame, i) => {
			const word = document.createElement("span");
			word.textContent = frame.text;
			word.dataset.state = stateOf(run.start + i, marked);
			if (frame.context.paragraphStart) word.dataset.paragraph = "";
			return word;
		});
		element.append(...words);
		strip.append(element);
		const item = { element, words, run };
		mounted.set(run.start, item);
		return item;
	};

	/** Read where a run's words begin: every one in a single pass, with nothing written between. */
	const measure = (list: readonly Frame[], run: Run) => {
		const { element, words } = mount(list, run);
		const box = element.getBoundingClientRect();
		const starts = words.map((word) => {
			const rect = word.getBoundingClientRect();
			return leftward ? box.right - rect.right : rect.left - box.left;
		});
		return { starts, width: box.width };
	};

	const reset = (list: readonly Frame[], width: number) => {
		laid = list;
		leftward = readsLeftward(list);
		band.dir = leftward ? "rtl" : "ltr";
		strip.replaceChildren();
		mounted.clear();
		placed = undefined;
		track = createTrack({
			frames: list,
			measure: (run) => measure(list, run),
			behind: width * LINE_AT + SPARE,
			ahead: width * (1 - LINE_AT) + SPARE,
		});
	};

	const position = (list: readonly Frame[], runs: TrackView["runs"]) => {
		const wanted = new Set(runs.map(({ run }) => run.start));
		for (const [start, item] of mounted) {
			if (wanted.has(start)) continue;
			item.element.remove();
			mounted.delete(start);
		}
		for (const { run, at } of runs) {
			const { element } = mount(list, run);
			element.style[leftward ? "right" : "left"] = `${at}px`;
		}
		placed = runs;
	};

	/** Only the words between the old current Frame and the new one change state. */
	const mark = (index: number) => {
		if (index === marked) return;
		const from = Math.min(index, marked);
		const to = Math.max(index, marked);
		for (const { words, run } of mounted.values()) {
			const end = Math.min(run.end, to + 1);
			for (let i = Math.max(run.start, from); i < end; i++) {
				const word = words[i - run.start] as HTMLElement;
				word.dataset.state = stateOf(i, index);
			}
		}
		marked = index;
	};

	const draw = (index: number, progress: number) => {
		last = [index, progress];
		const list = frames();
		if (list !== laid) {
			const width = band.clientWidth;
			// A band that is not on screen has nothing to lay out yet.
			if (width === 0) return;
			marked = index;
			reset(list, width);
		}
		if (!track || list.length === 0) return;
		const view = track.place(index, progress);
		if (view.runs !== placed) position(list, view.runs);
		const x = leftward ? view.x : -view.x;
		strip.style.transform = `translate3d(${x}px, 0, 0)`;
		mark(index);
	};

	return {
		draw,
		relayout() {
			laid = undefined;
			if (last) draw(...last);
		},
		dispose() {
			laid = undefined;
			track = undefined;
			mounted.clear();
			strip.replaceChildren();
		},
	};
}

/**
 * Calls `changed` when the words may no longer be where they were measured: the band's width
 * changed, or the face, size or spacing did, which `probe` (a sample set in the same style)
 * shows by changing size, or a web font arrived. Returns a function that stops.
 */
export function watchLayout(
	band: HTMLElement,
	probe: HTMLElement,
	changed: () => void,
): () => void {
	const shape = () =>
		`${band.clientWidth} ${probe.offsetWidth} ${probe.offsetHeight}`;
	let known = shape();
	const observer = new ResizeObserver(() => {
		const next = shape();
		if (next === known) return;
		known = next;
		changed();
	});
	observer.observe(band);
	observer.observe(probe);
	// A face for letters the probe does not hold (latin-ext) leaves the probe as it was.
	document.fonts.addEventListener("loadingdone", changed);
	return () => {
		observer.disconnect();
		document.fonts.removeEventListener("loadingdone", changed);
	};
}
