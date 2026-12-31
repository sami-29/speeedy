import "fake-indexeddb/auto";
import type { Document } from "@speeedy/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLibraryStore,
	LIBRARY_DB_NAME,
	type LibraryStore,
} from "../src/lib/library/store.ts";
import {
	createTextSpeedSaver,
	pendingSpeedKey,
	recoverPendingSpeeds,
} from "../src/lib/library/text-speed-saver.ts";

function memoryStorage() {
	const items = new Map<string, string>();
	return {
		items,
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
		key: (index: number) => [...items.keys()][index] ?? null,
		get length() {
			return items.size;
		},
	};
}

const waitingIn = (storage: ReturnType<typeof memoryStorage>) =>
	[...storage.items.keys()].filter((key) =>
		key.startsWith("speeedy.pending-speeds"),
	);

const doc = (text: string): Document => ({
	version: 1,
	blocks: [{ kind: "paragraph", text, spans: [] }],
});

describe("the Text Speed saver", () => {
	let listeners: Map<string, () => void>;
	let clock: number;
	beforeEach(() => {
		vi.useFakeTimers();
		clock = 1_000;
		listeners = new Map();
		const target = {
			addEventListener: (type: string, listener: () => void) =>
				listeners.set(type, listener),
			removeEventListener: (type: string) => listeners.delete(type),
		};
		vi.stubGlobal("window", target);
		vi.stubGlobal("document", { ...target, visibilityState: "visible" });
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const saverFor = (
		storage: ReturnType<typeof memoryStorage>,
		save = vi.fn(async (_wpm: number | null, _at: number) => undefined),
		id = "doc-1",
	) => ({
		save,
		saver: createTextSpeedSaver({
			id,
			contentHash: `hash-${id}`,
			storage,
			save,
			now: () => clock,
		}),
	});

	it("writes the Library once a slider drag settles, with the last speed", async () => {
		const storage = memoryStorage();
		const { save, saver } = saverFor(storage);
		for (const wpm of [310, 320, 330, 340]) {
			saver.set(wpm);
			clock += 16;
			vi.advanceTimersByTime(16);
		}
		expect(save).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1_000);
		expect(save).toHaveBeenCalledTimes(1);
		expect(save.mock.calls[0]?.[0]).toBe(340);
		await vi.runAllTimersAsync();
		// The Library has it: nothing is left waiting.
		expect(waitingIn(storage)).toEqual([]);
		saver.dispose();
	});

	it("keeps each change on the device at once, before the Library has it", () => {
		const storage = memoryStorage();
		const { saver } = saverFor(storage);
		saver.set(410);
		expect(
			JSON.parse(storage.items.get(pendingSpeedKey("doc-1")) ?? "{}"),
		).toEqual({ wpm: 410, at: 1_000, contentHash: "hash-doc-1" });
		saver.dispose();
	});

	it("writes at once when the page goes away", () => {
		const storage = memoryStorage();
		const { save, saver } = saverFor(storage);
		saver.set(420);
		listeners.get("pagehide")?.();
		expect(save).toHaveBeenCalledWith(420, 1_000);
		saver.dispose();
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("writes what is waiting when the reader leaves the text", () => {
		const storage = memoryStorage();
		const { save, saver } = saverFor(storage);
		saver.set(null);
		saver.dispose();
		expect(save).toHaveBeenCalledWith(null, 1_000);
	});

	it("tells two changes in one millisecond apart", () => {
		const storage = memoryStorage();
		const { save, saver } = saverFor(storage);
		saver.set(300);
		saver.flush();
		saver.set(310);
		saver.flush();
		expect(save.mock.calls.map(([, at]) => at)).toEqual([1_000, 1_001]);
		saver.dispose();
	});

	it("keeps two texts' waiting speeds apart, as two tabs do", async () => {
		const storage = memoryStorage();
		const never = vi.fn(() => new Promise<undefined>(() => undefined));
		const one = saverFor(storage, never, "doc-1").saver;
		const two = saverFor(storage, never, "doc-2").saver;
		one.set(300);
		two.set(500);
		expect(waitingIn(storage)).toEqual([
			pendingSpeedKey("doc-1"),
			pendingSpeedKey("doc-2"),
		]);
	});

	it("never erases another tab's waiting speed when its own is saved", async () => {
		const storage = memoryStorage();
		const never = vi.fn(() => new Promise<undefined>(() => undefined));
		// Tab A reads what is waiting; tab B writes its speed before tab A writes back.
		let meanwhile: (() => void) | undefined;
		const tabA = {
			...storage,
			getItem: (key: string) => {
				const value = storage.getItem(key);
				const run = meanwhile;
				meanwhile = undefined;
				run?.();
				return value;
			},
			key: storage.key,
			get length() {
				return storage.length;
			},
		};
		const one = createTextSpeedSaver({
			id: "doc-1",
			storage: tabA,
			save: async () => undefined,
			now: () => clock,
		});
		const two = saverFor(storage, never, "doc-2").saver;
		one.set(300);
		meanwhile = () => two.set(500);
		one.flush();
		await vi.runAllTimersAsync();
		expect(waitingIn(storage)).toEqual([pendingSpeedKey("doc-2")]);
	});
});

describe("a Text Speed the last page left waiting", () => {
	let counter = 0;
	let clock = 1_000;
	let store: LibraryStore;
	beforeEach(() => {
		clock = 1_000;
		store = createLibraryStore({
			name: `${LIBRARY_DB_NAME}-speed-saver-${++counter}`,
			now: () => clock,
		});
	});
	afterEach(() => store.close());

	const pending = (entries: Record<string, unknown>) => {
		const storage = memoryStorage();
		for (const [id, entry] of Object.entries(entries))
			storage.setItem(pendingSpeedKey(id), JSON.stringify(entry));
		return storage;
	};

	it("is taken into the Library on the next visit", async () => {
		const { meta } = await store.addDocument({
			document: doc("one two three"),
			title: "One",
			language: "en",
		});
		const storage = pending({
			[meta.id]: { wpm: 460, at: 2_000, contentHash: meta.contentHash },
		});
		await recoverPendingSpeeds(storage, store);
		expect(await store.get(meta.id)).toMatchObject({
			wpm: 460,
			wpmChangedAt: 2_000,
		});
		expect(waitingIn(storage)).toEqual([]);
	});

	it("loses to a later change the Library already holds", async () => {
		const { meta } = await store.addDocument({
			document: doc("one two three"),
			title: "One",
			language: "en",
		});
		clock = 3_000;
		await store.setTextSpeed(meta.id, 300);
		await recoverPendingSpeeds(
			pending({ [meta.id]: { wpm: 460, at: 2_000 } }),
			store,
		);
		expect((await store.get(meta.id))?.wpm).toBe(300);
	});

	it("is dropped when its text is gone, and a damaged entry is skipped", async () => {
		const storage = pending({
			gone: { wpm: 460, at: 2_000 },
			bad: { wpm: "fast", at: 2_000 },
		});
		await recoverPendingSpeeds(storage, store);
		expect(waitingIn(storage)).toEqual([]);
	});
});
