import { baseLanguage, readFeature } from "@speeedy/contracts";
import { deviceStorage, readJson } from "#lib/device-storage.ts";
import { loadPrefs } from "#lib/reader/listen/prefs.ts";
import {
	createVoiceList,
	pickVoice,
	type VoiceLike,
} from "#lib/reader/listen/voices.ts";
import { canUseOnDeviceVoice, onDeviceVoice } from "#lib/voice/instance.ts";
import { KOKORO_VOICE } from "#lib/voice/kokoro-speaker.ts";
import { consentFor } from "#lib/voice/server-voice-consent.ts";
import { serverVoice } from "#lib/voice/server-voices.ts";
import { readVoiceHours } from "#lib/voice/voice-hours.ts";

/** What Listen would choose a voice from. */
export type VoiceFacts = {
	language: string;
	/** The voice the reader chose for each language, by `voiceURI`. */
	chosen: Record<string, string>;
	/** Server Voices are in the reader's plan, and they have agreed to their use. */
	serverVoices: boolean;
	/** The on-device voice is downloaded. */
	downloaded: boolean;
	/** The browser's voices, once loaded. */
	browser: readonly VoiceLike[];
};

/**
 * Whether Listen would speak this text, by its own order: a Server Voice the reader chose and
 * allowed, the downloaded on-device voice when they chose it, then a browser voice for the
 * text's language. A browser with speech but no voice for it cannot speak.
 */
export function canListen(facts: VoiceFacts): boolean {
	const code = baseLanguage(facts.language);
	const chosen = facts.chosen[code ?? "und"];
	if (code === "en") {
		if (facts.serverVoices && serverVoice(chosen)) return true;
		if (facts.downloaded && chosen === KOKORO_VOICE.voiceURI) return true;
	}
	return pickVoice(facts.browser, facts.language, chosen).voice !== undefined;
}

/** Browsers fill their voice list late: wait this long for it before deciding. */
const VOICES_WAIT_MS = 1500;

function browserVoices(): Promise<readonly VoiceLike[]> {
	const synthesis = window.speechSynthesis as SpeechSynthesis | undefined;
	if (!synthesis) return Promise.resolve([]);
	const list = createVoiceList(synthesis);
	if (list.voices.length > 0) {
		list.dispose();
		return Promise.resolve(list.voices);
	}
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			const { voices } = list;
			list.dispose();
			resolve(voices);
		};
		const timer = setTimeout(done, VOICES_WAIT_MS);
		list.subscribe((voices) => {
			if (voices.length > 0) done();
		});
	});
}

/** The Account signed in now has agreed to Server Voices: Listen asks each one for itself. */
async function hasAgreed(storage: ReturnType<typeof deviceStorage>) {
	const account = (await readVoiceHours())?.account;
	return consentFor(readJson(storage, "speeedy.server-voices"), account).agreed;
}

/**
 * Whether Listen can really speak `language` here. It reads and never writes: no consent
 * notice is raised, nothing is downloaded and no voice is chosen.
 */
export async function listenVoice(language: string): Promise<boolean> {
	const storage = deviceStorage();
	const chosen = loadPrefs(storage).voices;
	const code = baseLanguage(language);
	const picked = chosen[code ?? "und"];
	const serverVoices =
		code === "en" &&
		serverVoice(picked) !== undefined &&
		(await readFeature(fetch, "serverVoices")) === true &&
		(await hasAgreed(storage));
	let downloaded = false;
	if (code === "en" && picked === KOKORO_VOICE.voiceURI) {
		downloaded =
			canUseOnDeviceVoice() && (await onDeviceVoice().check()) === "downloaded";
	}
	const facts = { language, chosen, serverVoices, downloaded, browser: [] };
	// A voice already settled needs no wait for the browser's list.
	if (canListen(facts)) return true;
	return canListen({ ...facts, browser: await browserVoices() });
}
