import { describe, expect, it } from "vitest";
import {
	BED_CACHE,
	createRecordingFetcher,
} from "../src/lib/audio/recordings.ts";

const URL_ = "/audio/beds/rain.m4a";

/** The slice of Cache Storage the fetcher uses, kept in a map. */
function fakeCaches(broken: "open" | "put" | undefined = undefined) {
	const kept = new Map<string, Response>();
	const opened: string[] = [];
	return {
		kept,
		opened,
		open: async (name: string) => {
			if (broken === "open") throw new Error("blocked");
			opened.push(name);
			return {
				match: async (url: string) => kept.get(url)?.clone(),
				put: async (url: string, response: Response) => {
					if (broken === "put") throw new Error("quota");
					kept.set(url, response);
				},
			};
		},
	};
}

function network(answer: () => Response | Promise<Response>) {
	const asked: string[] = [];
	return {
		asked,
		fetch: async (url: string) => {
			asked.push(url);
			return answer();
		},
	};
}

const audio = () =>
	new Response(new Uint8Array([1, 2, 3]), {
		headers: { "content-type": "audio/mp4" },
	});

const bytes = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)];

describe("the recording fetcher", () => {
	it("keeps what it fetched, and gives it back with the network gone", async () => {
		const caches = fakeCaches();
		const online = network(audio);
		const first = createRecordingFetcher({ fetch: online.fetch, caches });
		expect(bytes(await first(URL_))).toEqual([1, 2, 3]);
		expect(caches.opened).toContain(BED_CACHE);

		const offline = network(() => {
			throw new TypeError("Failed to fetch");
		});
		const later = createRecordingFetcher({ fetch: offline.fetch, caches });
		expect(bytes(await later(URL_))).toEqual([1, 2, 3]);
		expect(offline.asked).toEqual([]);
		expect(online.asked).toEqual([URL_]);
	});

	for (const [why, answer] of [
		["the file is missing", () => new Response("no", { status: 404 })],
		[
			"a page comes back in its place",
			() =>
				new Response("<!doctype html>", {
					headers: { "content-type": "text/html; charset=utf-8" },
				}),
		],
	] as const) {
		it(`fails and keeps nothing when ${why}`, async () => {
			const caches = fakeCaches();
			const fetcher = createRecordingFetcher({
				fetch: network(answer).fetch,
				caches,
			});
			await expect(fetcher(URL_)).rejects.toThrow();
			expect(caches.kept.size).toBe(0);
		});
	}

	it("fails when offline with nothing kept", async () => {
		const fetcher = createRecordingFetcher({
			fetch: () => Promise.reject(new TypeError("Failed to fetch")),
			caches: fakeCaches(),
		});
		await expect(fetcher(URL_)).rejects.toThrow("Failed to fetch");
	});

	for (const broken of ["open", "put"] as const) {
		it(`still fetches when the cache cannot ${broken}`, async () => {
			const fetcher = createRecordingFetcher({
				fetch: network(audio).fetch,
				caches: fakeCaches(broken),
			});
			expect(bytes(await fetcher(URL_))).toEqual([1, 2, 3]);
		});
	}

	it("still fetches in a browser with no Cache Storage", async () => {
		const fetcher = createRecordingFetcher({
			fetch: network(audio).fetch,
			caches: undefined,
		});
		expect(bytes(await fetcher(URL_))).toEqual([1, 2, 3]);
	});
});
