import { type Document, hashDocument } from "@speeedy/contracts";
import { type LibraryStore, textSpeed } from "../library/store.ts";

/**
 * The Text Speed of the text being shared, when the Library holds the same text (the same
 * content hash), or null: the Share Link then offers the Usual Speed. `parse` reads the
 * pasted text as /reader would, so the same words give the same hash.
 */
export async function sharedTextSpeed(
	text: string,
	{
		parse,
		library,
	}: {
		parse: (text: string) => Promise<Document | null>;
		library: Pick<LibraryStore, "list">;
	},
): Promise<number | null> {
	const document = await parse(text);
	if (!document) return null;
	const hash = await hashDocument(document);
	const held = (await library.list()).find((meta) => meta.contentHash === hash);
	return held ? textSpeed(held) : null;
}
