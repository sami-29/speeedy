import { describe, expect, it } from "vitest";
import {
	decideMove,
	handOver,
	hasLibrary,
	type MoveWindow,
	readLibrary,
	SPEEEDY_APP,
	targetUrl,
} from "./move.js";

const PAGES = "speeedy.pages.dev";

describe("deciding what a visit does", () => {
	it("stays anywhere but speeedy.pages.dev, so local runs and Classic are untouched", () => {
		expect(
			decideMove({
				host: "localhost",
				search: "",
				hasLibrary: true,
				remembered: null,
			}),
		).toBe("stay");
		expect(
			decideMove({
				host: "speeedy.app",
				search: "?move",
				hasLibrary: true,
				remembered: null,
			}),
		).toBe("stay");
	});

	it("sends a browser with no Library straight to speeedy.app", () => {
		expect(
			decideMove({
				host: PAGES,
				search: "",
				hasLibrary: false,
				remembered: null,
			}),
		).toBe("redirect");
	});

	it("shows the move screen to a browser that holds a Library", () => {
		expect(
			decideMove({
				host: PAGES,
				search: "",
				hasLibrary: true,
				remembered: null,
			}),
		).toBe("screen");
	});

	it("does not ask again once the Library moved or the reader said Start fresh", () => {
		for (const remembered of ["moved", "declined"] as const) {
			expect(
				decideMove({ host: PAGES, search: "", hasLibrary: true, remembered }),
			).toBe("redirect");
		}
	});

	it("shows the screen whenever speeedy.app sends the reader back with ?move", () => {
		expect(
			decideMove({
				host: PAGES,
				search: "?move",
				hasLibrary: true,
				remembered: "declined",
			}),
		).toBe("screen");
		expect(
			decideMove({
				host: PAGES,
				search: "?move=1",
				hasLibrary: false,
				remembered: null,
			}),
		).toBe("screen");
	});
});

describe("where the redirect goes", () => {
	it("keeps the path, query and hash on speeedy.app", () => {
		expect(
			targetUrl({ pathname: "/reader", search: "?wpm=300", hash: "#top" }),
		).toBe(`${SPEEEDY_APP}/reader?wpm=300#top`);
	});

	it("drops the move flag", () => {
		expect(targetUrl({ pathname: "/", search: "?move&a=1", hash: "" })).toBe(
			`${SPEEEDY_APP}/?a=1`,
		);
	});
});

describe("whether this browser holds a Library", () => {
	it("counts saved documents", () => {
		expect(hasLibrary({ documents: [{}], profile: null })).toBe(true);
	});

	it("counts a profile that has read something", () => {
		expect(
			hasLibrary({ documents: [], profile: { totalWordsRead: 120 } }),
		).toBe(true);
	});

	it("counts a profile with Sessions or a benchmark, even with nothing read", () => {
		expect(
			hasLibrary({
				documents: [],
				profile: { totalWordsRead: 0, sessions: [{}] },
			}),
		).toBe(true);
		expect(
			hasLibrary({
				documents: [],
				profile: { totalWordsRead: 0, baselineWpm: 310 },
			}),
		).toBe(true);
	});

	it("ignores an empty database and an untouched profile", () => {
		expect(hasLibrary({ documents: [], profile: null })).toBe(false);
		expect(hasLibrary({ documents: [], profile: { totalWordsRead: 0 } })).toBe(
			false,
		);
	});
});

type Listener = (event: {
	origin: string;
	source: unknown;
	data: unknown;
}) => void;

function fakeWindows() {
	const listeners = new Set<Listener>();
	const sent: { message: unknown; origin: string }[] = [];
	const popup = {
		postMessage(message: unknown, origin: string) {
			sent.push({ message, origin });
		},
		closed: false,
	};
	const win: MoveWindow = {
		addEventListener: (_type, listener) => listeners.add(listener),
		removeEventListener: (_type, listener) => listeners.delete(listener),
		setTimeout: (callback, ms) => setTimeout(callback, ms) as unknown as number,
		clearTimeout: (handle) => clearTimeout(handle),
	};
	const emit = (origin: string, source: unknown, data: unknown) => {
		for (const listener of [...listeners]) listener({ origin, source, data });
	};
	return { win, popup, sent, emit, listeners };
}

const PAYLOAD = {
	documents: [{ id: "d1" }],
	profile: null,
	lastDocumentId: "d1",
};

describe("handing the Library over", () => {
	it("sends the Library once speeedy.app says it is ready, to speeedy.app only", async () => {
		const { win, popup, sent, emit } = fakeWindows();
		const done = handOver({ win, popup, payload: PAYLOAD });
		emit(SPEEEDY_APP, popup, { type: "speeedy:move:ready", version: 1 });
		expect(sent).toEqual([
			{
				message: { type: "speeedy:move:payload", version: 1, payload: PAYLOAD },
				origin: SPEEEDY_APP,
			},
		]);
		emit(SPEEEDY_APP, popup, {
			type: "speeedy:move:done",
			version: 1,
			imported: 1,
			duplicate: 0,
			skipped: 0,
		});
		expect(await done).toEqual({
			ok: true,
			imported: 1,
			duplicate: 0,
			skipped: 0,
		});
	});

	it("ignores a ready from any other origin or window", async () => {
		const { win, popup, sent, emit } = fakeWindows();
		const done = handOver({ win, popup, payload: PAYLOAD, timeoutMs: 20 });
		emit("https://evil.example", popup, {
			type: "speeedy:move:ready",
			version: 1,
		});
		emit(SPEEEDY_APP, {}, { type: "speeedy:move:ready", version: 1 });
		expect(sent).toEqual([]);
		expect(await done).toEqual({ ok: false, reason: "timeout" });
	});

	it("sends the Library again when the reader reloads speeedy.app's window", async () => {
		const { win, popup, sent, emit } = fakeWindows();
		void handOver({ win, popup, payload: PAYLOAD, timeoutMs: 20 });
		emit(SPEEEDY_APP, popup, { type: "speeedy:move:ready", version: 1 });
		emit(SPEEEDY_APP, popup, { type: "speeedy:move:ready", version: 1 });
		expect(sent).toHaveLength(2);
	});

	it("stops waiting when the reader closes speeedy.app's window", async () => {
		const { win, popup } = fakeWindows();
		const done = handOver({ win, popup, payload: PAYLOAD, timeoutMs: 60_000 });
		popup.closed = true;
		expect(await done).toEqual({ ok: false, reason: "closed" });
	});

	it("reports speeedy.app's error", async () => {
		const { win, popup, emit } = fakeWindows();
		const done = handOver({ win, popup, payload: PAYLOAD });
		emit(SPEEEDY_APP, popup, { type: "speeedy:move:ready", version: 1 });
		emit(SPEEEDY_APP, popup, {
			type: "speeedy:move:error",
			version: 1,
			reason: "import-failed",
		});
		expect(await done).toEqual({ ok: false, reason: "import-failed" });
	});

	it("stops listening once it is settled", async () => {
		const { win, popup, emit, listeners } = fakeWindows();
		const done = handOver({ win, popup, payload: PAYLOAD });
		emit(SPEEEDY_APP, popup, {
			type: "speeedy:move:error",
			version: 1,
			reason: "invalid-payload",
		});
		await done;
		expect(listeners.size).toBe(0);
	});
});

describe("unavailable storage", () => {
	it("keeps a failed read distinct from an empty Library", async () => {
		const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			value: {
				open() {
					throw new Error("Storage unavailable");
				},
			},
		});
		try {
			expect(await readLibrary()).toBe(null);
		} finally {
			if (original) Object.defineProperty(globalThis, "indexedDB", original);
			else Reflect.deleteProperty(globalThis, "indexedDB");
		}
	});
});
