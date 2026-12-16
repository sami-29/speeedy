import type { VoiceLike } from "../reader/listen/voices.ts";

// English Kokoro-82M voices in voice-server/speeedy_voice/voices.py.
const ids = [
	"af_alloy",
	"af_aoede",
	"af_bella",
	"af_heart",
	"af_jessica",
	"af_kore",
	"af_nicole",
	"af_nova",
	"af_river",
	"af_sarah",
	"af_sky",
	"am_adam",
	"am_echo",
	"am_eric",
	"am_fenrir",
	"am_liam",
	"am_michael",
	"am_onyx",
	"am_puck",
	"am_santa",
	"bf_alice",
	"bf_emma",
	"bf_isabella",
	"bf_lily",
	"bm_daniel",
	"bm_fable",
	"bm_george",
	"bm_lewis",
];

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
