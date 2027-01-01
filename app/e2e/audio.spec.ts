import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { PREVIEW_BED_S } from "../src/lib/audio/system.ts";
import { settings } from "./settings-panel.ts";
import { chooseTheme } from "./theme";

// Headless Chromium has an AudioContext but nobody to hear it, so these tests replace it with
// a stand-in that records what the page builds and asks of it. How it sounds is a manual check.

type Stub = {
	contexts: number;
	resumes: number;
	sources: number;
	loopingSources: number;
	stoppedSources: number;
	/** The loops still playing: started and not told to stop. */
	liveLoops: number;
	/** Of those, the ones playing a downloaded recording. */
	liveRecordings: number;
	oscillators: number;
	/** The pitch of every note, rounded, in the order they started. */
	notes: number[];
	state: string;
	/** Where the ambient bed's fade and duck gains are heading. */
	fade: number | null;
	duck: number | null;
	closed: number;
};

async function stubAudio(page: Page, options: { blocked?: boolean } = {}) {
	await page.addInitScript((given) => {
		const w = window as unknown as Record<string, unknown>;
		const record = {
			contexts: [] as unknown[],
			resumes: 0,
			sources: [] as {
				loop: boolean;
				stopped: boolean;
				recorded: boolean;
				to: unknown;
			}[],
			oscillators: 0,
			notes: [] as number[],
			closed: 0,
			blocked: given.blocked,
		};
		w.__audio = record;
		class Param {
			value: number;
			target: number;
			constructor(v: number) {
				this.value = v;
				this.target = v;
			}
			setValueAtTime(v: number) {
				this.value = v;
				this.target = v;
				return this;
			}
			linearRampToValueAtTime(v: number) {
				this.target = v;
				return this;
			}
			exponentialRampToValueAtTime(v: number) {
				this.target = v;
				return this;
			}
			setTargetAtTime(v: number) {
				this.target = v;
				return this;
			}
			cancelScheduledValues() {
				return this;
			}
		}
		class Node {
			to: unknown = null;
			connect(next: unknown) {
				this.to = next;
				return next;
			}
			disconnect() {}
		}
		class Gain extends Node {
			gain = new Param(1);
		}
		class Source extends Node {
			buffer: unknown = null;
			loop = false;
			entry = {
				loop: false,
				stopped: false,
				recorded: false,
				to: null as unknown,
			};
			start() {
				this.entry.loop = this.loop;
				this.entry.recorded =
					(this.buffer as { recorded?: boolean } | null)?.recorded === true;
				this.entry.to = this;
				record.sources.push(this.entry);
			}
			stop() {
				this.entry.stopped = true;
			}
		}
		class Oscillator extends Node {
			type = "sine";
			frequency = new Param(440);
			start() {
				record.oscillators += 1;
				record.notes.push(Math.round(this.frequency.value));
			}
			stop() {}
		}
		class Context {
			state = "suspended";
			sampleRate = 8000;
			outputLatency = 0.01;
			destination = new Node();
			listeners = new Set<() => void>();
			private began = performance.now();
			get currentTime() {
				return this.state === "running"
					? (performance.now() - this.began) / 1000
					: 0;
			}
			constructor() {
				record.contexts.push(this);
			}
			createGain() {
				return new Gain();
			}
			createBufferSource() {
				return new Source();
			}
			createOscillator() {
				return new Oscillator();
			}
			createBiquadFilter() {
				return Object.assign(new Node(), {
					type: "lowpass",
					frequency: new Param(350),
					Q: new Param(1),
				});
			}
			createBuffer(_c: number, length: number) {
				return { getChannelData: () => new Float32Array(length) };
			}
			async decodeAudioData(bytes: ArrayBuffer) {
				if (bytes.byteLength === 0) throw new Error("nothing to decode");
				return {
					recorded: true,
					duration: 100,
					getChannelData: () => new Float32Array(0),
				};
			}
			async resume() {
				record.resumes += 1;
				if (record.blocked) return;
				this.setState("running");
			}
			async close() {
				record.closed += 1;
				this.setState("closed");
			}
			addEventListener(_t: string, fn: () => void) {
				this.listeners.add(fn);
			}
			removeEventListener(_t: string, fn: () => void) {
				this.listeners.delete(fn);
			}
			setState(next: string) {
				this.state = next;
				for (const fn of [...this.listeners]) fn();
			}
		}
		Object.defineProperty(window, "AudioContext", {
			value: Context,
			configurable: true,
		});
		Object.defineProperty(window, "webkitAudioContext", {
			value: undefined,
			configurable: true,
		});
	}, options);
}

/** A voice that starts and never ends, enough for Listen to be speaking. */
async function stubVoice(page: Page) {
	await page.addInitScript(() => {
		class Utterance {
			lang = "";
			voice: unknown = null;
			rate = 1;
			volume = 1;
			onstart?: (event: unknown) => void;
			text: string;
			constructor(text: string) {
				this.text = text;
			}
		}
		Object.defineProperty(window, "SpeechSynthesisUtterance", {
			value: Utterance,
			configurable: true,
		});
		Object.defineProperty(window, "speechSynthesis", {
			value: {
				getVoices: () => [],
				addEventListener() {},
				removeEventListener() {},
				speak(utterance: Utterance) {
					const w = window as unknown as { __spoken?: number };
					w.__spoken = (w.__spoken ?? 0) + 1;
					setTimeout(() => utterance.onstart?.({}), 5);
				},
				cancel() {},
			},
			configurable: true,
		});
	});
}

const stub = (page: Page): Promise<Stub> =>
	page.evaluate(() => {
		type Rec = {
			contexts: { state: string; setState(s: string): void }[];
			resumes: number;
			sources: {
				loop: boolean;
				stopped: boolean;
				recorded: boolean;
				to: unknown;
			}[];
			oscillators: number;
			notes: number[];
			closed: number;
		};
		const record = (window as unknown as { __audio: Rec }).__audio;
		const last = record.sources[record.sources.length - 1];
		type G = { gain: { target: number }; to: G | null };
		const fade = (last?.to as { to: G | null } | undefined)?.to ?? null;
		const duck = fade?.to ?? null;
		return {
			contexts: record.contexts.length,
			resumes: record.resumes,
			sources: record.sources.length,
			loopingSources: record.sources.filter((s) => s.loop).length,
			stoppedSources: record.sources.filter((s) => s.stopped).length,
			liveLoops: record.sources.filter((s) => s.loop && !s.stopped).length,
			liveRecordings: record.sources.filter((s) => s.recorded && !s.stopped)
				.length,
			oscillators: record.oscillators,
			notes: [...record.notes],
			state: record.contexts[0]?.state ?? "none",
			fade: fade ? fade.gain.target : null,
			duck: duck ? duck.gain.target : null,
			closed: record.closed,
		};
	});

const SENTENCES = Array.from(
	{ length: 40 },
	(_, i) => `s${i + 1}a s${i + 1}b s${i + 1}c.`,
).join(" ");

/** Opens the pasted text, which lands paused, plays it, and opens the settings. */
async function startPasted(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await page.getByRole("button", { name: "Play", exact: true }).click();
	await openSettings(page);
}

/** The sound settings live in the settings panel. */
async function openSettings(page: Page) {
	await settings(page, "Audio");
	await page.getByRole("group", { name: "Sound", exact: true }).waitFor();
}

// The switch above the reading area.
const modeButton = (page: Page, name: string) =>
	page
		.getByRole("group", { name: "Reading Mode" })
		.first()
		.getByRole("button", { name });
const toggle = (page: Page) =>
	page.getByTestId("controls").getByRole("button", { name: /^(Play|Pause)$/ });

// startPasted leaves the text playing, so a test says which state it wants.
async function play(page: Page) {
	if ((await toggle(page).textContent())?.trim() === "Play") {
		await toggle(page).click();
	}
	await expect(toggle(page)).toHaveText("Pause");
}
async function pause(page: Page) {
	if ((await toggle(page).textContent())?.trim() === "Pause") {
		await toggle(page).click();
	}
	await expect(toggle(page)).toHaveText("Play");
}

const panel = (page: Page) => page.getByTestId("settings-panel");
const sounds = (page: Page) =>
	panel(page).getByRole("group", { name: "Sound", exact: true });
const check = (page: Page, name: string) =>
	(name === "Mute all sounds"
		? panel(page).getByRole("region", { name: "Quick settings" })
		: sounds(page)
	).getByRole("checkbox", { name, exact: true });
const speaker = (page: Page) =>
	page.getByTestId("reader-bar").getByRole("button", { name: "Mute sounds" });
const disclosure = (page: Page) =>
	sounds(page).getByText("Sound Set, Ambient Beds and tick pitch");
const preview = (page: Page, set: string) =>
	sounds(page).getByRole("button", { name: `Preview ${set}`, exact: true });

/** Opens the level inside the sound settings, if it is not open already. */
async function openLevel(page: Page) {
	const pitch = sounds(page).getByRole("group", { name: "Sound Set" });
	if (!(await pitch.isVisible())) await disclosure(page).click();
	await expect(pitch).toBeVisible();
}

const BED_NAMES = [
	"White noise",
	"Pink noise",
	"Brown noise",
	"Rain",
	"Café",
	"Fire",
];
const bed = (page: Page, name: string) => check(page, name);

/** Turns an Ambient Bed on, in the level inside the open sound settings. */
async function turnOn(page: Page, name: string) {
	await openLevel(page);
	await bed(page, name).check();
}

/** The paused reader with no settings open, over a pasted text. */
async function openPaused(page: Page) {
	await page.goto("/reader");
	await page.getByRole("textbox", { name: "Text to read" }).fill(SENTENCES);
	await page.getByRole("button", { name: "Start", exact: true }).click();
	await expect(toggle(page)).toHaveText("Play");
}

/** How many notes start while `act` runs and for a moment after. */
async function notesDuring(page: Page, act: () => Promise<unknown>) {
	const before = (await stub(page)).oscillators;
	await act();
	await page.waitForTimeout(300);
	return (await stub(page)).notes.slice(before);
}

test.describe("sound", () => {
	test("makes no audio context until the reader touches something", async ({
		page,
	}) => {
		await stubAudio(page);
		await page.goto("/library");
		await page.waitForTimeout(300);
		expect((await stub(page)).contexts).toBe(0);
	});

	test("makes no audio context for a reader who muted", async ({ page }) => {
		await stubAudio(page);
		await page.addInitScript(() => {
			localStorage.setItem("speeedy.audio", JSON.stringify({ muted: true }));
		});
		await openPaused(page);
		await play(page);
		await page.waitForTimeout(300);
		expect((await stub(page)).contexts).toBe(0);
	});

	test("a new reader hears the buttons and a tick on every word, with nothing to set up", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await play(page);
		// A sentence end ticks lower than the words before it.
		await expect
			.poll(async () => (await stub(page)).notes)
			.toEqual(expect.arrayContaining([880, 660]));
		await pause(page);
		const press = await notesDuring(page, () =>
			page.getByRole("button", { name: "Settings", exact: true }).click(),
		);
		expect(press).toEqual([880]);
		expect((await stub(page)).contexts).toBe(1);
	});

	test("a button, a link and a switch each sound inside the app", async ({
		page,
	}) => {
		await stubAudio(page);
		await page.goto("/library");
		const button = await notesDuring(page, () =>
			page.getByRole("button", { name: "Theme", exact: true }).click(),
		);
		expect(button).toEqual([880]);
		const choice = await notesDuring(page, () =>
			page.getByRole("radio", { name: "Cozy", exact: true }).check(),
		);
		expect(choice).toEqual([880, 1100]);
		await page.keyboard.press("Escape");
		const link = await notesDuring(page, () =>
			page.getByRole("link", { name: "Training", exact: true }).click(),
		);
		expect(link).toEqual([660]);
	});

	// Story 39: the page never plays a sound the reader didn't ask for. Interface Sounds
	// belong to the app; the front door, the search pages and the legal pages stay silent.
	test("nothing sounds on the front door, a search page or a legal page", async ({
		page,
	}) => {
		await stubAudio(page);
		for (const path of [
			"/",
			"/reading-speed-test",
			"/epub-speed-reader",
			"/privacy",
			"/terms",
		]) {
			await page.goto(path);
			const pressed = await notesDuring(page, () =>
				page
					.getByRole("button", { name: "Send feedback", exact: true })
					.click(),
			);
			expect(pressed, path).toEqual([]);
			expect((await stub(page)).contexts, path).toBe(0);
		}
	});

	test("Interface Sounds and the Word Tick each have a switch, and each works alone", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		await expect(check(page, "Interface sounds")).toBeChecked();
		await expect(check(page, "Tick on each word")).toBeChecked();
		await check(page, "Interface sounds").uncheck();
		await page.keyboard.press("Escape");
		const silentPlay = await notesDuring(page, () => play(page));
		// The ticks, and no press of the Play button's own.
		expect(silentPlay.length).toBeGreaterThan(0);
		await pause(page);
		expect(
			await notesDuring(page, () =>
				page.getByRole("button", { name: "Settings", exact: true }).click(),
			),
		).toEqual([]);
		await check(page, "Interface sounds").check();
		await check(page, "Tick on each word").uncheck();
		await page.keyboard.press("Escape");
		// One press of Play, and no ticks.
		expect(await notesDuring(page, () => play(page))).toEqual([880]);
	});

	test("Sound settings show the switches, volumes and mute, with the Sound Sets one level in", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		for (const name of [
			"Mute all sounds",
			"Interface sounds",
			"Tick on each word",
		]) {
			await expect(check(page, name)).toBeVisible();
		}
		await expect(sounds(page).getByTestId("cue-volume")).toHaveText("50%");
		await expect(sounds(page).getByTestId("ambient-volume")).toHaveText("30%");
		const glass = sounds(page).getByRole("radio", { name: "Glass" });
		await expect(glass).toBeHidden();
		await expect(sounds(page).getByTestId("tick-pitch")).toBeHidden();
		await disclosure(page).click();
		await expect(sounds(page).getByTestId("tick-pitch")).toBeVisible();
		await expect(
			sounds(page).getByRole("radio", { name: "Speeedy" }),
		).toBeChecked();
		for (const set of [
			"Speeedy",
			"Soft pop",
			"Woodblock",
			"Typewriter",
			"Glass",
		]) {
			await expect(preview(page, set)).toBeVisible();
		}
		// A preview plays the Set, and the choice stays where it was.
		const heard = await notesDuring(page, () => preview(page, "Glass").click());
		expect(heard).toEqual([1848, 1638, 1386]);
		await expect(
			sounds(page).getByRole("radio", { name: "Speeedy" }),
		).toBeChecked();
		await glass.check();
		const press = await notesDuring(page, () =>
			page.getByRole("button", { name: "Close settings" }).click(),
		);
		expect(press).toEqual([1848]);
	});

	test("keeps the Sound Set when the Theme changes", async ({ page }) => {
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		await openLevel(page);
		await sounds(page).getByRole("radio", { name: "Woodblock" }).check();
		await page.keyboard.press("Escape");
		await chooseTheme(page, { theme: "Editorial (experimental)" });
		await openSettings(page);
		await openLevel(page);
		await expect(
			sounds(page).getByRole("radio", { name: "Woodblock" }),
		).toBeChecked();
		await page.reload();
		await openSettings(page);
		await openLevel(page);
		await expect(
			sounds(page).getByRole("radio", { name: "Woodblock" }),
		).toBeChecked();
	});

	test("the speaker button mutes every sound, and brings them back", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await expect(speaker(page)).toHaveAttribute("aria-pressed", "false");
		await speaker(page).click();
		await expect(speaker(page)).toHaveAttribute("aria-pressed", "true");
		await openSettings(page);
		await expect(check(page, "Mute all sounds")).toBeChecked();
		expect(
			await notesDuring(page, async () => {
				await page.keyboard.press("Escape");
				await play(page);
				await page.waitForTimeout(500);
			}),
		).toEqual([]);
		await pause(page);
		await speaker(page).click();
		await expect(speaker(page)).toHaveAttribute("aria-pressed", "false");
		expect((await notesDuring(page, () => play(page))).length).toBeGreaterThan(
			0,
		);
	});

	test("Shift+S mutes and unmutes, and is listed with the shortcuts", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await page.keyboard.press("Shift+S");
		await expect(speaker(page)).toHaveAttribute("aria-pressed", "true");
		await expect(
			page.getByRole("status").filter({ hasText: "muted" }),
		).toHaveText("Sounds muted");
		await page.keyboard.press("Shift+S");
		await expect(speaker(page)).toHaveAttribute("aria-pressed", "false");
		await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
		await expect(
			page.getByRole("list", { name: "Keyboard shortcuts" }),
		).toContainText("Mute or unmute the sounds");
	});

	test("mute leaves a Listen voice playing", async ({ page }) => {
		await stubAudio(page);
		await stubVoice(page);
		await openPaused(page);
		await modeButton(page, "Listen").click();
		await expect(page.getByTestId("listen")).toBeVisible();
		await speaker(page).click();
		await play(page);
		await page.waitForTimeout(300);
		await expect(toggle(page)).toHaveText("Pause");
		expect(
			await page.evaluate(
				() => (window as unknown as { __spoken: number }).__spoken,
			),
		).toBeGreaterThan(0);
	});

	test("Pomodoro chimes as the break starts and as it runs out", async ({
		page,
	}) => {
		await stubAudio(page);
		await page.clock.install();
		await page.goto("/reader");
		await page
			.getByRole("textbox", { name: "Text to read" })
			.fill(Array.from({ length: 4_000 }, (_, i) => `w${i}`).join(" "));
		await page.getByRole("button", { name: "Start", exact: true }).click();
		await openSettings(page);
		await (await settings(page, "Pomodoro"))
			.getByRole("checkbox", { name: "Pomodoro timer" })
			.check();
		const focus = panel(page).getByRole("spinbutton", { name: /^Focus/ });
		await focus.fill("5");
		await focus.press("Enter");
		const rest = panel(page).getByRole("spinbutton", { name: /^Break/ });
		await rest.fill("1");
		await rest.press("Enter");
		await check(page, "Tick on each word").uncheck();
		await page.getByRole("button", { name: "Close settings" }).click();
		await play(page);
		await page.clock.fastForward("05:01");
		await expect(page.getByTestId("pomodoro-break")).toBeVisible();
		await expect
			.poll(async () => (await stub(page)).notes.join(" "))
			.toContain("784 659 523");
		await page.clock.fastForward("01:01");
		await expect
			.poll(async () => (await stub(page)).notes.join(" "))
			.toContain("523 659 784");
	});

	test("ambient noise plays while reading, in one context, and fades on pause", async ({
		page,
	}) => {
		await stubAudio(page);
		await startPasted(page);
		await pause(page);
		await turnOn(page, "Pink noise");
		expect((await stub(page)).loopingSources).toBe(0);
		await play(page);
		await expect.poll(async () => (await stub(page)).loopingSources).toBe(1);
		let seen = await stub(page);
		expect(seen.contexts).toBe(1);
		expect(seen.state).toBe("running");
		expect(seen.fade).toBe(1);
		await pause(page);
		await expect.poll(async () => (await stub(page)).fade).toBe(0);
		seen = await stub(page);
		expect(seen.contexts).toBe(1);
		await play(page);
		await expect.poll(async () => (await stub(page)).fade).toBe(1);
		expect((await stub(page)).contexts).toBe(1);
	});

	test("ambient noise plays in Listen too, and ducks under the voice", async ({
		page,
	}) => {
		await stubAudio(page);
		await stubVoice(page);
		await startPasted(page);
		await turnOn(page, "Brown noise");
		await modeButton(page, "Listen").click();
		await expect(page.getByTestId("listen")).toBeVisible();
		await play(page);
		await expect
			.poll(async () => (await stub(page)).loopingSources)
			.toBeGreaterThan(0);
		await expect.poll(async () => (await stub(page)).duck).toBeLessThan(0.5);
		await pause(page);
		await expect.poll(async () => (await stub(page)).duck).toBe(1);
	});

	test("does not duck in a silent mode", async ({ page }) => {
		await stubAudio(page);
		await startPasted(page);
		await pause(page);
		await turnOn(page, "White noise");
		await play(page);
		await expect.poll(async () => (await stub(page)).loopingSources).toBe(1);
		await page.waitForTimeout(200);
		expect((await stub(page)).duck).toBe(1);
	});

	test("ticks on each word in a silent mode, and stops on pause", async ({
		page,
	}) => {
		await stubAudio(page);
		await startPasted(page);
		await pause(page);
		await play(page);
		await expect
			.poll(async () => (await stub(page)).oscillators)
			.toBeGreaterThan(2);
		await pause(page);
		const paused = (await stub(page)).oscillators;
		await page.waitForTimeout(600);
		expect((await stub(page)).oscillators).toBe(paused);
	});

	test("offers the tick only where nothing is spoken, and the voice volume only where something is", async ({
		page,
	}) => {
		await stubAudio(page);
		await stubVoice(page);
		await startPasted(page);
		await expect(page.getByLabel("Tick on each word")).toBeVisible();
		await expect(page.getByTestId("voice-volume")).toHaveCount(0);
		await modeButton(page, "Listen").click();
		await expect(page.getByTestId("listen")).toBeVisible();
		await expect(page.getByLabel("Tick on each word")).toHaveCount(0);
		await expect(page.getByTestId("voice-volume")).toBeVisible();
		await openLevel(page);
		await expect(bed(page, "Rain")).toBeVisible();
	});

	test("keeps the sound settings on this device and never sends them", async ({
		page,
	}) => {
		await stubAudio(page);
		const requests: string[] = [];
		page.on("request", (request) => requests.push(request.url()));
		await startPasted(page);
		await turnOn(page, "White noise");
		for (let i = 0; i < 3; i++) {
			await page.getByRole("button", { name: "Louder ambient noise" }).click();
		}
		await expect(page.getByTestId("ambient-volume")).toHaveText("60%");
		await page.getByLabel("Tick on each word").check();
		const saved = await page.evaluate(() =>
			localStorage.getItem("speeedy.audio"),
		);
		expect(JSON.parse(saved ?? "{}")).toMatchObject({
			beds: ["white"],
			tick: true,
			volumes: { ambient: 0.6 },
		});
		await page.reload();
		// The reader comes back with the text it had.
		await openSettings(page);
		await openLevel(page);
		await expect(bed(page, "White noise")).toBeChecked();
		await expect(page.getByLabel("Tick on each word")).toBeChecked();
		await pause(page);
		await play(page);
		await expect
			.poll(async () => (await stub(page)).loopingSources)
			.toBeGreaterThan(0);
		// Nothing about sound leaves the page: no audio files, no request that names it.
		const origin = new URL(page.url()).origin;
		for (const url of requests) {
			expect(url.startsWith(origin) || url.startsWith("data:")).toBe(true);
			expect(url).not.toMatch(/\.(mp3|ogg|wav|m4a|aac)(\?|$)/);
			expect(new URL(url).search).not.toMatch(/ambient|volume|tick/i);
		}
	});

	test("starts the context on the first gesture when the browser held it back", async ({
		page,
	}) => {
		await stubAudio(page, { blocked: true });
		await startPasted(page);
		await pause(page);
		await turnOn(page, "Pink noise");
		await play(page);
		await expect
			.poll(async () => (await stub(page)).resumes)
			.toBeGreaterThan(0);
		expect((await stub(page)).state).toBe("suspended");
		await page.evaluate(() => {
			(window as unknown as { __audio: { blocked: boolean } }).__audio.blocked =
				false;
		});
		await page.getByTestId("controls").click({ position: { x: 2, y: 2 } });
		await expect.poll(async () => (await stub(page)).state).toBe("running");
		expect((await stub(page)).contexts).toBe(1);
	});

	test("resumes after the system interrupts the context, when the page comes back", async ({
		page,
	}) => {
		await stubAudio(page);
		await startPasted(page);
		await turnOn(page, "Pink noise");
		await play(page);
		await expect.poll(async () => (await stub(page)).state).toBe("running");
		const before = (await stub(page)).resumes;
		await page.evaluate(() => {
			const record = (
				window as unknown as {
					__audio: { contexts: { setState(s: string): void }[] };
				}
			).__audio;
			record.contexts[0]?.setState("interrupted");
			window.dispatchEvent(new Event("focus"));
		});
		await expect.poll(async () => (await stub(page)).state).toBe("running");
		expect((await stub(page)).resumes).toBeGreaterThan(before);
	});

	test("leaving the reader fades the noise out", async ({ page }) => {
		await stubAudio(page);
		await startPasted(page);
		await turnOn(page, "Pink noise");
		await expect.poll(async () => (await stub(page)).fade).toBe(1);
		await page.getByRole("button", { name: "New text", exact: true }).click();
		await expect.poll(async () => (await stub(page)).fade).toBe(0);
	});

	for (const viewport of [
		{ name: "390px", width: 390, height: 844 },
		{ name: "desktop", width: 1280, height: 800 },
	]) {
		for (const mode of ["RSVP", "Listen"]) {
			test(`axe passes on the sound settings in ${mode} at ${viewport.name}, and they fit`, async ({
				page,
			}) => {
				await stubAudio(page);
				await stubVoice(page);
				await page.setViewportSize({
					width: viewport.width,
					height: viewport.height,
				});
				await startPasted(page);
				// Paused, so the reading chrome shows: while playing it is hidden on purpose,
				// and axe would race the end of the text. On a phone the sheet
				// covers the transport, so it closes for the pause.
				await page.keyboard.press("Escape");
				await page.getByRole("button", { name: "Pause", exact: true }).click();
				await modeButton(page, mode).click();
				await openSettings(page);
				const group = page.getByRole("group", { name: "Sound", exact: true });
				await disclosure(page).click();
				await group.scrollIntoViewIfNeeded();
				await expect(group).toBeVisible();
				const overflow = await page.evaluate(
					() =>
						document.documentElement.scrollWidth >
						document.documentElement.clientWidth,
				);
				expect(overflow).toBe(false);
				const results = await new AxeBuilder({ page })
					.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
					.analyze();
				expect(results.violations).toEqual([]);
			});
		}
	}
});

test.describe("Ambient Beds", () => {
	// The recordings are watched and cut off at the network, which a service worker would hide.
	test.use({ serviceWorkers: "block" });

	/** Every request for a bed's recording, as the page makes them. */
	function recordingRequests(page: Page) {
		const urls: string[] = [];
		page.on("request", (request) => {
			if (/\/audio\/beds\//.test(request.url())) urls.push(request.url());
		});
		return urls;
	}

	test("every bed is off on a new device, one level in, each with a preview", async ({
		page,
	}) => {
		// The page's clock is faked, so the test skips over the preview's six seconds instead of
		// waiting them out: under a loaded run that wait pushed it past the test timeout.
		await page.clock.install();
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		await expect(bed(page, "Rain")).toBeHidden();
		await openLevel(page);
		for (const name of BED_NAMES) {
			await expect(bed(page, name)).not.toBeChecked();
			await expect(preview(page, name)).toBeVisible();
		}
		// A preview plays the bed while the text stays paused, and leaves it off.
		await preview(page, "Pink noise").click();
		await expect.poll(async () => (await stub(page)).liveLoops).toBe(1);
		await expect(bed(page, "Pink noise")).not.toBeChecked();
		await expect(toggle(page)).toHaveText("Play");
		// Still playing just before the preview's end, and stopped just after it.
		await page.clock.fastForward((PREVIEW_BED_S - 0.5) * 1000);
		expect((await stub(page)).liveLoops).toBe(1);
		await page.clock.fastForward(1000);
		await expect.poll(async () => (await stub(page)).liveLoops).toBe(0);
		await preview(page, "Fire").click();
		await expect.poll(async () => (await stub(page)).liveRecordings).toBe(1);
	});

	test("beds layer, and each switches off on its own", async ({ page }) => {
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		await turnOn(page, "Pink noise");
		await turnOn(page, "Brown noise");
		await page.keyboard.press("Escape");
		await play(page);
		await expect.poll(async () => (await stub(page)).liveLoops).toBe(2);
		await openSettings(page);
		await openLevel(page);
		await bed(page, "Pink noise").uncheck();
		await expect.poll(async () => (await stub(page)).liveLoops).toBe(1);
		await expect(bed(page, "Brown noise")).toBeChecked();
	});

	test("a single bed saved before beds could be layered carries over", async ({
		page,
	}) => {
		await stubAudio(page);
		await page.addInitScript(() => {
			if (localStorage.getItem("speeedy.audio") === null) {
				localStorage.setItem(
					"speeedy.audio",
					JSON.stringify({ ambient: "brown" }),
				);
			}
		});
		await openPaused(page);
		await openSettings(page);
		await openLevel(page);
		await expect(bed(page, "Brown noise")).toBeChecked();
		await expect(bed(page, "Pink noise")).not.toBeChecked();
		await page.keyboard.press("Escape");
		await play(page);
		await expect.poll(async () => (await stub(page)).liveLoops).toBe(1);
	});

	test("a recording comes from Speeedy's own origin, only once turned on, and is kept", async ({
		page,
	}) => {
		await stubAudio(page);
		const requests = recordingRequests(page);
		await openPaused(page);
		await openSettings(page);
		await openLevel(page);
		await turnOn(page, "Pink noise");
		expect(requests).toEqual([]);
		await turnOn(page, "Rain");
		const origin = new URL(page.url()).origin;
		await expect
			.poll(() => requests)
			.toEqual([`${origin}/audio/beds/rain.m4a`]);
		await page.keyboard.press("Escape");
		await play(page);
		await expect.poll(async () => (await stub(page)).liveRecordings).toBe(1);

		// With the network cut off from the file, the kept copy plays.
		await page.route("**/audio/beds/**", (route) => route.abort());
		await page.reload();
		await openSettings(page);
		await openLevel(page);
		await expect(bed(page, "Rain")).toBeChecked();
		await page.keyboard.press("Escape");
		await play(page);
		await expect.poll(async () => (await stub(page)).liveRecordings).toBe(1);
		expect(requests).toHaveLength(1);
	});

	test("when the download fails, the synthesized stand-in keeps playing", async ({
		page,
	}) => {
		await stubAudio(page);
		await page.route("**/audio/beds/**", (route) => route.abort());
		const requests = recordingRequests(page);
		await openPaused(page);
		await openSettings(page);
		await turnOn(page, "Café");
		await page.keyboard.press("Escape");
		await play(page);
		await expect
			.poll(async () => (await stub(page)).liveLoops)
			.toBeGreaterThan(0);
		await expect.poll(() => requests.length).toBeGreaterThan(0);
		await page.waitForTimeout(500);
		const seen = await stub(page);
		expect(seen.liveLoops).toBeGreaterThan(0);
		expect(seen.liveRecordings).toBe(0);
	});

	test("Sound settings credit the three recordings and their authors", async ({
		page,
	}) => {
		await stubAudio(page);
		await openPaused(page);
		await openSettings(page);
		await openLevel(page);
		const credits = sounds(page).getByTestId("bed-credits");
		await expect(credits).toBeVisible();
		for (const [title, author, id] of [
			["Rain from Indoors - Perfect loop", "samesamesame", "242889"],
			["Ambience-cafe001", "samyi", "382314"],
			["Crackling Flames (loop)", "NickTayloe", "813328"],
		]) {
			await expect(credits).toContainText(`“${title}” by ${author}`);
			await expect(
				credits.getByRole("link", { name: `freesound.org/s/${id}` }),
			).toHaveAttribute("href", `https://freesound.org/s/${id}/`);
		}
	});
});
