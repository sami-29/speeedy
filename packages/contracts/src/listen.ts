/**
 * Languages in Listen: the primary language of a tag, and the fixed list of them that the
 * `listen_start` event may carry. The list is closed so a language can never be a way to send
 * free text: anything off it goes as `other`.
 */

/** Other tags for a language the lists below name once. */
const ALIASES: Readonly<Record<string, string>> = {
	nb: "no",
	nn: "no",
	iw: "he",
};

const PRIMARY = /^[a-z]{2,3}$/;

/**
 * The primary language of a BCP 47 tag, lower case, with the region and script dropped
 * (`en-GB` and `en_GB` are `en`) and a few synonyms joined (`nb` is `no`). Undefined for
 * nothing, `und` and anything that is not a tag.
 */
export function baseLanguage(
	tag: string | null | undefined,
): string | undefined {
	if (typeof tag !== "string") return undefined;
	const primary = tag.toLowerCase().split(/[-_]/, 1)[0] ?? "";
	if (!PRIMARY.test(primary) || primary === "und") return undefined;
	return ALIASES[primary] ?? primary;
}

/** The languages a reader can pick for a document, and `other` for the rest. */
export const LISTEN_LANGUAGES = [
	"en",
	"es",
	"fr",
	"de",
	"it",
	"pt",
	"nl",
	"sv",
	"da",
	"no",
	"fi",
	"pl",
	"cs",
	"sk",
	"sl",
	"hr",
	"sr",
	"ru",
	"uk",
	"bg",
	"tr",
	"el",
	"hu",
	"ro",
	"ar",
	"he",
	"hi",
	"ja",
	"ko",
	"zh",
	"other",
] as const;

export type ListenLanguage = (typeof LISTEN_LANGUAGES)[number];

/** A document's language as the `listen_start` event carries it. */
export function listenLanguage(tag: string | null | undefined): ListenLanguage {
	const base = baseLanguage(tag);
	return (LISTEN_LANGUAGES as readonly string[]).includes(base ?? "")
		? (base as ListenLanguage)
		: "other";
}

/**
 * The English Kokoro-82M voices the voice server speaks (voice-server/speeedy_voice/voices.py),
 * by id. Sync carries the Server Voice a reader chose as one of these and nothing else, so a
 * Device or browser voice's name can never leave the device.
 */
export const SERVER_VOICE_IDS = [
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
] as const;

export type ServerVoiceId = (typeof SERVER_VOICE_IDS)[number];

/**
 * How many Server Voice requests an Account may have in flight at once. The Worker holds one
 * place per request and refuses the next with `too_many_in_flight`; the app waits for a place.
 */
export const MAX_VOICE_IN_FLIGHT = 2;

export function isServerVoiceId(value: unknown): value is ServerVoiceId {
	return (
		typeof value === "string" &&
		(SERVER_VOICE_IDS as readonly string[]).includes(value)
	);
}
