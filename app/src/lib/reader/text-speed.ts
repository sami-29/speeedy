/**
 * Where the reading speed comes from (GLOSSARY: Text Speed, Usual Speed). Everything that
 * shows or uses a speed asks `speedInUse`: the reader, time left, the ramp, Sessions, Share
 * Links and Speed Zones all read the speed it gives.
 */
export type SpeedSources = {
	/** This visit's own speed: a Share Link's, or a Lesson's that sets its own. */
	visit?: number;
	/** The open text's Text Speed, or null while it follows the Usual Speed. */
	text: number | null;
	/** The reader's Usual Speed, which new texts start at. */
	usual: number;
};

/** The speed in use: this visit's, then the text's own, then the Usual Speed. */
export function speedInUse({ visit, text, usual }: SpeedSources): number {
	return visit ?? text ?? usual;
}
