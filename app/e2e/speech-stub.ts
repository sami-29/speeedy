import type { Page } from "@playwright/test";

// Headless Chromium has no browser voices, so these tests replace speechSynthesis with a
// stand-in that speaks on a timer. It can report word boundaries or, like Chrome's network
// voices, leave them out. What a real voice does is a manual check.

export type StubConfig = {
	/** Report a boundary for each word. */
	boundaries: boolean;
	/** Voices, by voiceURI, that report no word whatever `boundaries` says. "" is the default voice. */
	quietVoices: string[];
	/** Milliseconds each word takes to say. */
	msPerWord: number;
	/** The voices appear this long after the page asks, as in Chrome. */
	voicesAfterMs: number;
	/** Leave speechSynthesis out of the page altogether. */
	missing: boolean;
};

export type Spoken = {
	text: string;
	lang: string;
	voice: string | null;
	rate: number;
};

const DEFAULTS: StubConfig = {
	boundaries: true,
	quietVoices: [],
	msPerWord: 250,
	voicesAfterMs: 0,
	missing: false,
};

export async function stubSpeech(page: Page, config: Partial<StubConfig> = {}) {
	await page.addInitScript(
		(given) => {
			const settings = given as StubConfig;
			const w = window as unknown as Record<string, unknown>;
			const define = (name: string, value: unknown) =>
				Object.defineProperty(window, name, { value, configurable: true });
			if (settings.missing) {
				define("speechSynthesis", undefined);
				define("SpeechSynthesisUtterance", undefined);
				return;
			}
			const all = [
				{
					voiceURI: "local-en-us",
					name: "Local English",
					lang: "en-US",
					localService: true,
					default: true,
				},
				{
					voiceURI: "local-en-gb",
					name: "British English",
					lang: "en-GB",
					localService: true,
					default: false,
				},
				{
					voiceURI: "local-fr",
					name: "Voix francaise",
					lang: "fr-FR",
					localService: true,
					default: false,
				},
			];
			let loaded = settings.voicesAfterMs === 0;
			const changed = new Set<() => void>();
			if (!loaded) {
				setTimeout(() => {
					loaded = true;
					for (const listener of [...changed]) listener();
				}, settings.voicesAfterMs);
			}
			const state = { spoken: [] as unknown[], cancels: 0, speaking: 0 };
			w.__speech = state;
			type Fake = {
				text: string;
				lang: string;
				voice: { voiceURI: string } | null;
				rate: number;
				onstart?: (event: unknown) => void;
				onboundary?: (event: unknown) => void;
				onend?: (event: unknown) => void;
				onerror?: (event: unknown) => void;
			};
			let timers: ReturnType<typeof setTimeout>[] = [];
			let current: Fake | null = null;
			class Utterance {
				lang = "";
				voice: unknown = null;
				rate = 1;
				pitch = 1;
				volume = 1;
				onstart: Fake["onstart"];
				onboundary: Fake["onboundary"];
				onend: Fake["onend"];
				onerror: Fake["onerror"];
				text: string;
				constructor(text: string) {
					this.text = text;
				}
			}
			define("SpeechSynthesisUtterance", Utterance);
			define("speechSynthesis", {
				speaking: false,
				pending: false,
				paused: false,
				getVoices: () => (loaded ? all : []),
				addEventListener: (type: string, listener: () => void) => {
					if (type === "voiceschanged") changed.add(listener);
				},
				removeEventListener: (type: string, listener: () => void) => {
					if (type === "voiceschanged") changed.delete(listener);
				},
				speak(utterance: Fake) {
					state.spoken.push({
						text: utterance.text,
						lang: utterance.lang,
						voice: utterance.voice ? utterance.voice.voiceURI : null,
						rate: utterance.rate,
					});
					current = utterance;
					state.speaking += 1;
					const words = [...utterance.text.matchAll(/\S+/g)];
					timers.push(
						setTimeout(() => utterance.onstart?.({}), 5),
						...words.map((word, i) =>
							setTimeout(
								() => {
									const quiet = settings.quietVoices.includes(
										utterance.voice?.voiceURI ?? "",
									);
									if (settings.boundaries && !quiet) {
										utterance.onboundary?.({
											name: "word",
											charIndex: word.index ?? 0,
										});
									}
								},
								10 + i * settings.msPerWord,
							),
						),
						setTimeout(
							() => {
								current = null;
								utterance.onend?.({});
							},
							10 + words.length * settings.msPerWord,
						),
					);
				},
				cancel() {
					state.cancels += 1;
					for (const timer of timers) clearTimeout(timer);
					timers = [];
					const was = current;
					current = null;
					was?.onerror?.({ error: "canceled" });
				},
			});
		},
		{ ...DEFAULTS, ...config },
	);
}

export const spoken = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as { __speech: { spoken: Spoken[] } }).__speech.spoken,
	);
export const cancels = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as { __speech: { cancels: number } }).__speech.cancels,
	);
