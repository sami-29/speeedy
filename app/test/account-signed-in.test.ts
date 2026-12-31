import { expect, it, vi } from "vitest";
import {
	onSignedInChange,
	signedInChanged,
} from "../src/lib/account/signed-in.ts";

it("tells this tab at once, and stops telling a listener that left", () => {
	const heard = vi.fn();
	const stop = onSignedInChange(heard);
	signedInChanged();
	expect(heard).toHaveBeenCalledTimes(1);
	stop();
	signedInChanged();
	expect(heard).toHaveBeenCalledTimes(1);
});

it("hears a sign-in or sign-out from another tab", async () => {
	const heard = vi.fn();
	const stop = onSignedInChange(heard);
	const otherTab = new BroadcastChannel("speeedy.signed-in");
	try {
		otherTab.postMessage("changed");
		await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
	} finally {
		otherTab.close();
		stop();
	}
});
