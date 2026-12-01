import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMissing = vi.fn<(message: string, trap: string) => Promise<string>>();
vi.mock("./classic-telemetry.js", () => ({
	classicTelemetry: () => ({ sendMissing, trackPageview: () => {} }),
}));

import "./classic-banner.js";
import type { ClassicBanner } from "./classic-banner.js";

let banner: ClassicBanner;

const settle = async () => {
	await banner.updateComplete;
	await new Promise((resolve) => setTimeout(resolve, 0));
	await banner.updateComplete;
};

const button = (name: RegExp) =>
	[...banner.querySelectorAll("button")].find((b) =>
		name.test(b.textContent ?? ""),
	);

async function openAndWrite(text: string) {
	button(/tell us what/i)?.click();
	await settle();
	const box = banner.querySelector("textarea") as HTMLTextAreaElement;
	box.value = text;
	box.dispatchEvent(new Event("input", { bubbles: true }));
	await settle();
}

beforeEach(async () => {
	sendMissing.mockReset();
	banner = document.createElement("classic-banner") as ClassicBanner;
	document.body.append(banner);
	await settle();
});

afterEach(() => banner.remove());

describe("the Classic banner", () => {
	it("says this is the old app and offers 2.0 as a full page load to the front door", () => {
		expect(banner.textContent).toMatch(/classic/i);
		const link = [...banner.querySelectorAll("a")].find((a) =>
			/speeedy 2\.0/i.test(a.textContent ?? ""),
		);
		expect(link?.getAttribute("href")).toBe("/");
	});

	it("offers 'Tell us what's missing' as a button, with no form showing yet", () => {
		expect(button(/tell us what's missing/i)).toBeDefined();
		expect(banner.querySelector("textarea")).toBeNull();
	});

	it("opens the form with a labelled message box and a hidden honeypot", async () => {
		button(/tell us what's missing/i)?.click();
		await settle();

		const box = banner.querySelector("textarea");
		expect(box).not.toBeNull();
		expect(box?.getAttribute("maxlength")).toBe("2000");
		expect(
			banner.querySelector('[role="dialog"], speeedy-dialog'),
		).not.toBeNull();
		const trap = banner.querySelector<HTMLInputElement>(
			'input[name="website"]',
		);
		expect(trap?.getAttribute("tabindex")).toBe("-1");
		expect(trap?.closest("[aria-hidden='true']")).not.toBeNull();
	});

	it("does not send an empty message", async () => {
		button(/tell us what's missing/i)?.click();
		await settle();

		const send = button(/^\s*send\s*$/i);
		expect(send?.disabled).toBe(true);
		expect(sendMissing).not.toHaveBeenCalled();
	});

	it("sends the message and thanks the reader", async () => {
		sendMissing.mockResolvedValue("sent");
		await openAndWrite("The pomodoro timer.");

		banner.querySelector("form")?.requestSubmit();
		await settle();

		expect(sendMissing).toHaveBeenCalledWith("The pomodoro timer.", "");
		expect(banner.textContent).toMatch(/thank you/i);
	});

	it("passes the honeypot field on, so the Worker can drop a bot", async () => {
		sendMissing.mockResolvedValue("sent");
		await openAndWrite("Hello");
		const trap = banner.querySelector<HTMLInputElement>(
			'input[name="website"]',
		);
		if (trap) trap.value = "https://spam.example";

		banner.querySelector("form")?.requestSubmit();
		await settle();

		expect(sendMissing).toHaveBeenCalledWith("Hello", "https://spam.example");
	});

	it("keeps the message and says so when the send fails", async () => {
		sendMissing.mockResolvedValue("failed");
		await openAndWrite("More voices");

		banner.querySelector("form")?.requestSubmit();
		await settle();

		expect(banner.textContent).toMatch(/could not send/i);
		expect(banner.querySelector("textarea")?.value).toBe("More voices");
	});

	it("asks the reader to wait a minute when the limit is reached", async () => {
		sendMissing.mockResolvedValue("rate_limited");
		await openAndWrite("More voices");

		banner.querySelector("form")?.requestSubmit();
		await settle();

		expect(banner.textContent).toMatch(/minute/i);
	});
});
