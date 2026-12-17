import { SERVER_VOICE_IDS } from "@speeedy/contracts";
import type { VoiceLike } from "../reader/listen/voices.ts";

// English Kokoro-82M voices in voice-server/speeedy_voice/voices.py, listed in contracts so
// Sync accepts these and no others.
const ids = SERVER_VOICE_IDS;

export const serverVoices = ids.map((id) => {
	const lang = id.startsWith("a") ? "en-US" : "en-GB";
	return {
		id,
		voiceURI: `speeedy:server/${id}`,
		name: `${id.charAt(3).toUpperCase()}${id.slice(4)} (${lang})`,
		lang,
		localService: false,
		default: false,
		sentencesAhead: 15,
	} satisfies VoiceLike & { id: string };
});

export const serverVoice = (uri?: string) =>
	serverVoices.find((voice) => voice.voiceURI === uri);
