// Who is signed in on this browser changed: a sign-in, a sign-out, a deleted Account, or every
// Sign-in ended by an undone email change. This tab hears it at once, the browser's other tabs
// through a channel. Work that belongs to one Account (Server Voice's waiting sentences) ends.

const CHANNEL = "speeedy.signed-in";

const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;

function open(): BroadcastChannel | undefined {
	if (channel === undefined && typeof BroadcastChannel !== "undefined") {
		channel = new BroadcastChannel(CHANNEL);
		channel.onmessage = notify;
		// Node keeps a process alive for an open channel; browsers have no unref.
		(channel as { unref?: () => void }).unref?.();
	}
	return channel;
}

function notify() {
	for (const listener of [...listeners]) listener();
}

/** Call once the session cookie has changed hands, here. */
export function signedInChanged(): void {
	notify();
	open()?.postMessage("changed");
}

/** `listener` runs on every change, in this tab or another. Returns the way to stop it. */
export function onSignedInChange(listener: () => void): () => void {
	open();
	listeners.add(listener);
	return () => listeners.delete(listener);
}
