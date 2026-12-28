/**
 * The largest word, in CSS px, that a Theme's flash animates. Past it a long, heavy capital
 * word fading in from 30% can light up more than WCAG 2.2's flash area (SC 2.3.1: a quarter
 * of a 341 x 256 field, more than three times a second), so the word is drawn at once
 * instead. Measured in every Speeedy face and Custom Theme, the worst fade at 92 px is about
 * 9% under that area; at 105 px it is over. On a wide screen 92 px is a text size of about
 * 120% in the Speeedy face, so the default size keeps its fade; a phone's largest word is
 * below it. `e2e/word-flash.spec.ts` measures the fade on both sides of it.
 */
export const FLASH_MAX_FONT_PX = 92;
