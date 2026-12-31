import { expect, it } from "vitest";
import {
	answered,
	anyoneAgreed,
	consentFor,
	noticeHidden,
} from "../src/lib/voice/server-voice-consent.ts";

// Security L2: the consent to send text to the voice server is the Account's, not the device's.
it("asks again when another Account signs in on the device", () => {
	const stored = answered(undefined, "acc_a", true);
	expect(consentFor(stored, "acc_a")).toEqual({ agreed: true, stored });
	expect(consentFor(stored, "acc_b").agreed).toBe(false);
});

it("keeps the consent of a reader who agreed before it was tied to an Account", () => {
	const { agreed, stored } = consentFor(true, "acc_a");
	expect(agreed).toBe(true);
	// Tied to the first Account it is read under, so the next one is asked.
	expect(stored).toEqual({ accounts: ["acc_a"] });
	expect(consentFor(stored, "acc_b").agreed).toBe(false);
});

it("waits to know the Account before it lets an Account's consent count", () => {
	expect(consentFor({ accounts: ["acc_a"] }, undefined).agreed).toBe(false);
	// A Worker that does not name the Account yet: the old consent still counts, untied.
	expect(consentFor(true, undefined)).toEqual({ agreed: true, stored: true });
});

it("keeps every Account that agreed, and drops only the one that declines", () => {
	const both = answered(answered(undefined, "acc_a", true), "acc_b", true);
	expect(consentFor(both, "acc_a").agreed).toBe(true);
	expect(consentFor(both, "acc_b").agreed).toBe(true);
	const declined = answered(both, "acc_b", false);
	expect(consentFor(declined, "acc_a").agreed).toBe(true);
	expect(consentFor(declined, "acc_b").agreed).toBe(false);
	expect(noticeHidden(declined)).toBe(true);
	expect(noticeHidden(both)).toBe(false);
	expect(noticeHidden(false)).toBe(true);
});

it("reads anything else as not asked yet", () => {
	for (const stored of [undefined, null, "yes", 1, { accounts: "acc_a" }])
		expect(consentFor(stored, "acc_a").agreed).toBe(false);
});

it("tells Training whether anyone here agreed, without knowing who is signed in", () => {
	expect(anyoneAgreed(true)).toBe(true);
	expect(anyoneAgreed({ accounts: ["acc_a"] })).toBe(true);
	expect(anyoneAgreed({ accounts: [], declined: true })).toBe(false);
	expect(anyoneAgreed(false)).toBe(false);
});
