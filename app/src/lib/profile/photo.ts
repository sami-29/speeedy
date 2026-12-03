/** The photo is kept as a square this size, as 1.x kept it: small enough for device storage. */
export const PHOTO_SIZE = 256;
const QUALITY = 0.85;

/**
 * A picked image as a 256 px square JPEG data URL, cut from its middle. Rejects for a file
 * the browser cannot read as an image.
 */
export async function photoFromFile(file: Blob): Promise<string> {
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.min(bitmap.width, bitmap.height);
		if (side === 0) throw new Error("The image is empty.");
		const canvas = document.createElement("canvas");
		canvas.width = PHOTO_SIZE;
		canvas.height = PHOTO_SIZE;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("This browser cannot draw the image.");
		context.drawImage(
			bitmap,
			(bitmap.width - side) / 2,
			(bitmap.height - side) / 2,
			side,
			side,
			0,
			0,
			PHOTO_SIZE,
			PHOTO_SIZE,
		);
		return canvas.toDataURL("image/jpeg", QUALITY);
	} finally {
		bitmap.close();
	}
}
