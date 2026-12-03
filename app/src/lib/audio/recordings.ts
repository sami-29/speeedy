/**
 * The cache the recorded beds are kept in once fetched, so they play offline. It is not a
 * precache, so no update of the app deletes it.
 */
export const BED_CACHE = "speeedy-ambient-beds-v1";

type BedCache = {
	match(url: string): Promise<Response | undefined>;
	put(url: string, response: Response): Promise<void>;
};

export type RecordingFetcherOptions = {
	fetch: (url: string) => Promise<Response>;
	/** Cache Storage. Without it, as on an insecure origin, only the browser's own cache keeps. */
	caches: { open(name: string): Promise<BedCache> } | undefined;
};

/**
 * Fetches a bed's recording from Speeedy's own origin: the kept copy if there is one, else
 * the network, and then kept. Rejects when there is neither.
 */
export function createRecordingFetcher({
	fetch,
	caches,
}: RecordingFetcherOptions): (url: string) => Promise<ArrayBuffer> {
	const open = async () => {
		try {
			return await caches?.open(BED_CACHE);
		} catch {
			return undefined;
		}
	};
	return async (url) => {
		const cache = await open();
		const kept = await cache?.match(url).catch(() => undefined);
		if (kept) return kept.arrayBuffer();
		const response = await fetch(url);
		// A page served in the file's place (a captive portal, a fallback) is not kept.
		const type = response.headers.get("content-type");
		if (!response.ok || type?.startsWith("text/")) {
			throw new Error(`No recording at ${url}`);
		}
		const bytes = await response.arrayBuffer();
		const copy = new Response(bytes.slice(0), { headers: response.headers });
		// A full or blocked store only means the recording is fetched again another time.
		await cache?.put(url, copy).catch(() => {});
		return bytes;
	};
}
