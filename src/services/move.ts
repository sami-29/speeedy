// The Move (ADR 0006): Speeedy now lives at speeedy.app, which cannot read this origin's
// storage. On speeedy.pages.dev only, this runs before the app loads. A browser with nothing
// here goes straight to speeedy.app. A browser holding a Library gets one screen: bring it
// over (one click opens speeedy.app/move, and the Library goes across by postMessage) or
// start fresh. Nothing here is ever deleted, and speeedy.app links back with ?move.

export const SPEEEDY_APP = "https://speeedy.app";
export const PAGES_DEV_HOST = "speeedy.pages.dev";

const MOVE_VERSION = 1;
const REMEMBER_KEY = "speeedy:move";
const LAST_DOC_KEY = "speeedy:last-doc-id";
const LEGACY_DB = "speeedy-db";

export type Remembered = "moved" | "declined";
export type MoveDecision = "stay" | "redirect" | "screen";

export type MovePayload = {
	documents: unknown[];
	profile: unknown;
	lastDocumentId: string | null;
};

const asksForMove = (search: string): boolean =>
	new URLSearchParams(search).has("move");

/** What this visit does, from where it is and what this browser holds. */
export function decideMove(visit: {
	host: string;
	search: string;
	hasLibrary: boolean;
	remembered: Remembered | null;
}): MoveDecision {
	if (visit.host !== PAGES_DEV_HOST) return "stay";
	if (asksForMove(visit.search)) return "screen";
	if (visit.remembered !== null) return "redirect";
	return visit.hasLibrary ? "screen" : "redirect";
}

/** The same page on speeedy.app, without the move flag. */
export function targetUrl(location: {
	pathname: string;
	search: string;
	hash: string;
}): string {
	const query = new URLSearchParams(location.search);
	query.delete("move");
	const search = query.size > 0 ? `?${query}` : "";
	return `${SPEEEDY_APP}${location.pathname}${search}${location.hash}`;
}

/** Saved documents, or a profile that has read something, kept Sessions or taken the benchmark. */
export function hasLibrary(
	payload: Pick<MovePayload, "documents" | "profile">,
): boolean {
	if (payload.documents.length > 0) return true;
	const profile = payload.profile as {
		totalWordsRead?: unknown;
		sessions?: unknown;
		baselineWpm?: unknown;
	} | null;
	if (!profile) return false;
	return (
		(typeof profile.totalWordsRead === "number" &&
			profile.totalWordsRead > 0) ||
		(Array.isArray(profile.sessions) && profile.sessions.length > 0) ||
		(typeof profile.baselineWpm === "number" && profile.baselineWpm > 0)
	);
}

type MoveListener = (event: {
	origin: string;
	source: unknown;
	data: unknown;
}) => void;

/** The parts of `window` the handover uses, so tests can fake them. */
export type MoveWindow = {
	addEventListener(type: "message", listener: MoveListener): void;
	removeEventListener(type: "message", listener: MoveListener): void;
	setTimeout(callback: () => void, ms: number): number;
	clearTimeout(handle: number): void;
};

export type HandOverResult =
	| { ok: true; imported: number; duplicate: number; skipped: number }
	| {
			ok: false;
			reason: "timeout" | "closed" | "invalid-payload" | "import-failed";
	  };

/**
 * Waits for speeedy.app/move in `popup` to say it is ready, sends it the Library, and
 * resolves with what it kept. Only messages from speeedy.app's origin and that window count.
 */
export function handOver(options: {
	win: MoveWindow;
	popup: {
		postMessage(message: unknown, targetOrigin: string): void;
		readonly closed?: boolean;
	};
	payload: MovePayload;
	timeoutMs?: number;
}): Promise<HandOverResult> {
	const { win, popup, payload, timeoutMs = 180_000 } = options;
	return new Promise((resolve) => {
		let watch = 0;
		const finish = (result: HandOverResult) => {
			win.removeEventListener("message", onMessage);
			win.clearTimeout(timer);
			win.clearTimeout(watch);
			resolve(result);
		};
		// A closed window never answers, so stop waiting for it.
		const watchClosed = () => {
			if (popup.closed) finish({ ok: false, reason: "closed" });
			else watch = win.setTimeout(watchClosed, 500);
		};
		const onMessage: MoveListener = (event) => {
			if (event.origin !== SPEEEDY_APP || event.source !== popup) return;
			const data = event.data as Record<string, unknown> | null;
			if (!data || typeof data !== "object" || data.version !== MOVE_VERSION)
				return;
			// Every ready gets the Library: a reloaded window is a new receiver that has none.
			if (data.type === "speeedy:move:ready") {
				popup.postMessage(
					{ type: "speeedy:move:payload", version: MOVE_VERSION, payload },
					SPEEEDY_APP,
				);
			} else if (data.type === "speeedy:move:done") {
				finish({
					ok: true,
					imported: Number(data.imported) || 0,
					duplicate: Number(data.duplicate) || 0,
					skipped: Number(data.skipped) || 0,
				});
			} else if (data.type === "speeedy:move:error") {
				finish({
					ok: false,
					reason:
						data.reason === "invalid-payload"
							? "invalid-payload"
							: "import-failed",
				});
			}
		};
		const timer = win.setTimeout(
			() => finish({ ok: false, reason: "timeout" }),
			timeoutMs,
		);
		win.addEventListener("message", onMessage);
		watch = win.setTimeout(watchClosed, 500);
	});
}

/** The 1.x Library as it is, read-only. Records are checked on speeedy.app, not here. */
export async function readLibrary(): Promise<MovePayload | null> {
	let lastDocumentId: string | null = null;
	try {
		lastDocumentId = localStorage.getItem(LAST_DOC_KEY) || null;
	} catch {
		// Storage blocked: there is nothing to move from it either.
	}
	const db = await new Promise<IDBDatabase | null>((resolve) => {
		try {
			const request = indexedDB.open(LEGACY_DB);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(null);
			request.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
	if (!db) return null;
	let failed = false;
	const read = <T>(store: string, run: (s: IDBObjectStore) => IDBRequest<T>) =>
		new Promise<T | null>((resolve) => {
			if (!db.objectStoreNames.contains(store)) return resolve(null);
			try {
				const request = run(
					db.transaction(store, "readonly").objectStore(store),
				);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => {
					failed = true;
					resolve(null);
				};
			} catch {
				failed = true;
				resolve(null);
			}
		});
	const [documents, profile] = await Promise.all([
		read("documents", (s) => s.getAll()),
		read("profile", (s) => s.get("user-profile")),
	]);
	db.close();
	if (failed) return null;
	return {
		documents: documents ?? [],
		profile: profile ?? null,
		lastDocumentId,
	};
}

function remembered(): Remembered | null {
	try {
		const value = localStorage.getItem(REMEMBER_KEY);
		return value === "moved" || value === "declined" ? value : null;
	} catch {
		return null;
	}
}

function remember(value: Remembered): void {
	try {
		localStorage.setItem(REMEMBER_KEY, value);
	} catch {
		// The reader is asked again next time, which is the safe side.
	}
}

/**
 * Runs before the app. Resolves true when the 1.x app should load: anywhere but pages.dev.
 * Otherwise it redirects or shows the move screen, and the app never starts.
 */
export async function startMove(): Promise<boolean> {
	if (location.hostname !== PAGES_DEV_HOST) return true;
	// A reader who already moved or declined goes straight on, even if storage fails now.
	if (!asksForMove(location.search) && remembered() !== null) {
		location.replace(targetUrl(location));
		return false;
	}
	const payload = await readLibrary();
	if (!payload) {
		showScreen(null);
		return false;
	}
	const decision = decideMove({
		host: location.hostname,
		search: location.search,
		hasLibrary: hasLibrary(payload),
		remembered: remembered(),
	});
	if (decision === "stay") return true;
	if (decision === "redirect") {
		location.replace(targetUrl(location));
		return false;
	}
	showScreen(payload);
	return false;
}

const STYLE = `
.move{min-height:100vh;display:grid;place-items:center;padding:24px;font:16px/1.5 system-ui,sans-serif;background:var(--move-bg);color:var(--move-fg)}
:root{--move-bg:#111;--move-fg:#f4f4f5;--move-muted:#a1a1aa;--move-accent:#f97316}
:root[data-theme=light]{--move-bg:#fafafa;--move-fg:#18181b;--move-muted:#52525b}
.move-card{max-width:30rem}
.move h1{font-size:1.6rem;line-height:1.2;margin:0 0 .75rem}
.move p{margin:0 0 1rem;color:var(--move-muted)}
.move-actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.5rem}
.move button,.move a.move-button{font:inherit;font-weight:600;padding:.7rem 1.1rem;border-radius:.5rem;border:1px solid var(--move-muted);background:transparent;color:var(--move-fg);cursor:pointer;text-decoration:none}
.move button.move-primary,.move a.move-primary{background:var(--move-accent);border-color:var(--move-accent);color:#111}
.move button:focus-visible,.move a:focus-visible{outline:2px solid var(--move-accent);outline-offset:2px}
`;

function showScreen(data: MovePayload | null): void {
	const style = document.createElement("style");
	style.textContent = STYLE;
	document.head.append(style);
	const root = document.createElement("main");
	root.className = "move";
	document.body.replaceChildren(root);

	const render = (html: string, wire: (scope: HTMLElement) => void) => {
		root.innerHTML = `<div class="move-card" role="region" aria-live="polite">${html}</div>`;
		wire(root);
		root.querySelector<HTMLElement>("button, a")?.focus();
	};

	if (!data) {
		render(
			`<h1>We couldn’t open your Library</h1>
 <p>Nothing was deleted. Close other Speeedy tabs, check that this browser allows site storage, then try again.</p>
 <div class="move-actions"><button class="move-primary">Try again</button><a class="move-button" href="${SPEEEDY_APP}/">Open Speeedy without moving</a></div>`,
			(scope) => {
				scope
					.querySelector("button")
					?.addEventListener("click", () => location.reload());
				// Set as a property, never inside the HTML: the address comes from the URL.
				const link = scope.querySelector<HTMLAnchorElement>("a");
				if (link) link.href = targetUrl(location);
			},
		);
		return;
	}
	const payload = data;
	const count = payload.documents.length;
	const has = hasLibrary(payload);
	const offer = () =>
		render(
			`<h1>Speeedy has moved to speeedy.app</h1>
			<p>${
				count > 0
					? `This browser holds your Speeedy Library: ${count} document${count === 1 ? "" : "s"}, with where you left off and your settings.`
					: "This browser holds your Speeedy settings and reading history."
			} Bring it over and carry on where you were. It stays on your device the whole way, and you need no account.</p>
			<div class="move-actions">
				<button class="move-primary" data-act="bring">Bring my Library</button>
				<button data-act="fresh">Start fresh</button>
			</div>`,
			(scope) => {
				scope
					.querySelector('[data-act="bring"]')
					?.addEventListener("click", bring);
				scope
					.querySelector('[data-act="fresh"]')
					?.addEventListener("click", confirmFresh);
			},
		);

	const nothing = () =>
		render(
			`<h1>No Library in this browser</h1>
			<p>This browser holds nothing from the old Speeedy. If you read on another browser or device, open speeedy.pages.dev there.</p>
			<div class="move-actions"><a class="move-button move-primary" href="${SPEEEDY_APP}/">Go to speeedy.app</a></div>`,
			() => {},
		);

	const confirmFresh = () =>
		render(
			`<h1>Start without your Library?</h1>
			<p>Nothing is deleted: your Library stays safe here at speeedy.pages.dev. To bring it over later, open speeedy.pages.dev/?move in this browser.</p>
			<div class="move-actions">
				<button class="move-primary" data-act="back">Bring my Library after all</button>
				<button data-act="go">Start fresh</button>
			</div>`,
			(scope) => {
				scope
					.querySelector('[data-act="back"]')
					?.addEventListener("click", bring);
				scope
					.querySelector('[data-act="go"]')
					?.addEventListener("click", () => {
						remember("declined");
						location.replace(targetUrl(location));
					});
			},
		);

	const failed = (message: string) =>
		render(
			`<h1>Your Library did not move</h1>
			<p>${message} Nothing was lost: your Library is still here.</p>
			<div class="move-actions">
				<button class="move-primary" data-act="bring">Try again</button>
				<button data-act="fresh">Start fresh</button>
			</div>`,
			(scope) => {
				scope
					.querySelector('[data-act="bring"]')
					?.addEventListener("click", bring);
				scope
					.querySelector('[data-act="fresh"]')
					?.addEventListener("click", confirmFresh);
			},
		);

	async function bring() {
		const popup = window.open(`${SPEEEDY_APP}/move`, "speeedy-move");
		if (!popup) {
			failed(
				"Your browser blocked the window speeedy.app opens in. Allow pop-ups for this page, then try again.",
			);
			return;
		}
		render(
			`<h1>Bringing your Library over…</h1><p>Keep this page open until speeedy.app says it is done.</p>`,
			() => {},
		);
		const result = await handOver({ win: window, popup, payload });
		if (result.ok) {
			remember("moved");
			const kept = result.imported + result.duplicate;
			render(
				`<h1>Your Library is on speeedy.app</h1>
				<p>${kept} document${kept === 1 ? "" : "s"} brought over${
					result.skipped > 0
						? `, ${result.skipped} left out because their text could not be read`
						: ""
				}. From now on this address takes you straight there.</p>
				<div class="move-actions"><a class="move-button move-primary" href="${SPEEEDY_APP}/library">Open Speeedy</a></div>`,
				() => {},
			);
			return;
		}
		failed(
			result.reason === "timeout"
				? "speeedy.app did not answer in time."
				: result.reason === "closed"
					? "The speeedy.app window closed before it finished."
					: "speeedy.app could not read it.",
		);
	}

	if (has) offer();
	else nothing();
}
