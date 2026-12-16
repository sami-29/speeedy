import { createAudioClock } from "@speeedy/engine";
import { expect, it, vi } from "vitest";
import { createServerSpeaker } from "../src/lib/voice/server-speaker.ts";
import { fakeScheduler, fakeVoiceAudio, settle } from "./fake-kokoro.ts";

it("reports a cold start after eight seconds and clears it on a seek", () => {
	vi.useFakeTimers();
	try {
		const sound = fakeVoiceAudio();
		const note = vi.fn();
		const speaker = createServerSpeaker({
			audio: sound.audio,
			clock: createAudioClock(
				() => sound.audio.context,
				fakeScheduler().options,
			),
			fallback: { speak: vi.fn(), cancel: vi.fn() },
			status: note,
			render: () => new Promise(() => {}),
		});
		speaker.speak(
			{ text: "Wait.", rate: 1 },
			{ start: vi.fn(), end: vi.fn(), error: vi.fn(), boundary: vi.fn() },
		);
		vi.advanceTimersByTime(7999);
		expect(note).toHaveBeenLastCalledWith("preparing");
		vi.advanceTimersByTime(1);
		expect(note).toHaveBeenLastCalledWith("starting");
		speaker.cancel();
		expect(note).toHaveBeenLastCalledWith(null);
	} finally {
		vi.useRealTimers();
	}
});

it("finishes the current sentence before switching to a device and returns on the next timed word", async () => {
	const sound = fakeVoiceAudio();
	const scheduler = fakeScheduler();
	const device = { speak: vi.fn(), cancel: vi.fn() };
	const note = vi.fn();
	const speaker = createServerSpeaker({
		audio: sound.audio,
		clock: createAudioClock(() => sound.audio.context, scheduler.options),
		fallback: device,
		status: note,
		render: async (text) => {
			if (text === "Second.") throw new Error("voice_budget_paused");
			return {
				samples: new Float32Array(10),
				sampleRate: 10,
				words: [
					{ offset: 0, start: 0, end: 0.5 },
					{ offset: 4, start: 0.5, end: 1 },
				],
				ms: 0,
				cached: false,
			};
		},
	});
	const handlers = {
		start: vi.fn(),
		end: vi.fn(),
		error: vi.fn(),
		boundary: vi.fn(),
	};
	speaker.speak(
		{ text: "One two.", rate: 1, next: ["Second.", "All clear."] },
		handlers,
	);
	await settle();
	expect(device.speak).not.toHaveBeenCalled();
	expect(handlers.boundary).toHaveBeenCalledWith(0);
	sound.context.currentTime = 0.5;
	scheduler.frame();
	expect(handlers.boundary).toHaveBeenLastCalledWith(4);
	sound.context.sources[0]?.end();
	speaker.speak({ text: "Second.", rate: 1, next: ["All clear."] }, handlers);
	await settle();
	expect(device.speak).toHaveBeenCalledWith(
		expect.objectContaining({ text: "Second.", voice: undefined }),
		expect.anything(),
	);
	expect(note).toHaveBeenLastCalledWith("busy");
	speaker.speak({ text: "All clear.", rate: 1 }, handlers);
	await settle();
	expect(note).toHaveBeenLastCalledWith(null);
	expect(sound.playing).toHaveLength(1);
	expect(device.speak).toHaveBeenCalledTimes(1);
	speaker.cancel();
});
