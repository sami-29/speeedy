import { describe, expect, it } from "vitest";
import { createClassicTelemetry } from "./classic-telemetry.js";

type Sent = {
	url: string;
	init: RequestInit;
	// biome-ignore lint/suspicious/noExplicitAny: the fake endpoint stores whatever arrives
	body: any;
};

function setup(
	respond: (n: number) => Response | Promise<never> = () =>
		new Response(null, { status: 202 }),
	standalone = false,
) {
	const sent: Sent[] = [];
	const timers: (() => void)[] = [];
	const fakeFetch = (async (url: string, init: RequestInit) => {
		sent.push({ url, init, body: JSON.parse(String(init.body)) });
		return respond(sent.length);
	}) as unknown as typeof fetch;
	const telemetry = createClassicTelemetry({
		fetch: fakeFetch,
		schedule: (fn) => void timers.push(fn),
		randomUUID: () => "7b1f0c9e-4c1d-4a53-9a43-0d6c7f1d2e11",
		standalone: () => standalone,
	});
	const flush = async () => {
		for (const fn of timers.splice(0)) fn();
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	};
	return { sent, telemetry, flush };
}

describe("the page view of /classic", () => {
	it("is one $pageview with the route /classic and nothing else", async () => {
		const { sent, telemetry, flush } = setup();
		telemetry.trackPageview();
		await flush();

		expect(sent).toHaveLength(1);
		expect(sent[0].url).toBe("/api/e");
		expect(sent[0].body).toEqual({
			visit: "7b1f0c9e-4c1d-4a53-9a43-0d6c7f1d2e11",
			events: [{ event: "$pageview", properties: { route: "/classic" } }],
		});
	});

	it("is counted once per page load, whatever the hash route does", async () => {
		const { sent, telemetry, flush } = setup();
		telemetry.trackPageview();
		telemetry.trackPageview();
		await flush();

		expect(sent).toHaveLength(1);
		expect(sent[0].body.events).toHaveLength(1);
	});

	it("sends no cookie and no referrer", async () => {
		const { sent, telemetry, flush } = setup();
		telemetry.trackPageview();
		await flush();

		expect(sent[0].init).toMatchObject({
			method: "POST",
			credentials: "omit",
			referrerPolicy: "no-referrer",
		});
	});
});

describe("what is missing from 2.0", () => {
	it("goes as a feedback message from the route /classic, with the honeypot field", async () => {
		const { sent, telemetry } = setup();
		const result = await telemetry.sendMissing("  A pomodoro timer.  ", "");

		expect(result).toBe("sent");
		expect(sent).toHaveLength(1);
		expect(sent[0].body).toEqual({
			visit: "7b1f0c9e-4c1d-4a53-9a43-0d6c7f1d2e11",
			website: "",
			events: [
				{
					event: "feedback_sent",
					properties: {
						topic: "idea",
						area: "other",
						message: "A pomodoro timer.",
						app_version: "classic",
						route: "/classic",
						surface: "web",
					},
				},
			],
		});
	});

	it("says pwa from an installed Classic", async () => {
		const { sent, telemetry } = setup(undefined, true);
		await telemetry.sendMissing("More voices", "");

		expect(sent[0].body.events[0].properties.surface).toBe("pwa");
	});

	it("cuts a message at the limit the endpoint takes", async () => {
		const { sent, telemetry } = setup();
		await telemetry.sendMissing("x".repeat(2500), "");

		expect(sent[0].body.events[0].properties.message).toHaveLength(2000);
	});

	it("sends nothing for a blank message", async () => {
		const { sent, telemetry } = setup();

		expect(await telemetry.sendMissing("   ", "")).toBe("failed");
		expect(sent).toHaveLength(0);
	});

	it("reports a rate limit and a failure to the caller", async () => {
		const limited = setup(() => new Response(null, { status: 429 }));
		expect(await limited.telemetry.sendMissing("More voices", "")).toBe(
			"rate_limited",
		);
		const down = setup(() => Promise.reject(new Error("offline")));
		expect(await down.telemetry.sendMissing("More voices", "")).toBe("failed");
	});
});
