import { describe, expect, it } from "vitest";
import { mailboxForm } from "../src/email";

describe("mailboxForm (issue 97)", () => {
	it("drops the dots of the local part at gmail.com, as Gmail does", () => {
		expect(mailboxForm("v.ic.tim@gmail.com")).toBe("victim@gmail.com");
	});

	it("drops a +tag at any domain", () => {
		expect(mailboxForm("victim+1@gmail.com")).toBe("victim@gmail.com");
		expect(mailboxForm("victim+a+b@gmail.com")).toBe("victim@gmail.com");
		expect(mailboxForm("John.Smith+1@corp.com")).toBe("john.smith@corp.com");
	});

	it("drops both together, and lowercases", () => {
		expect(mailboxForm("V.Ictim+News@GMail.com")).toBe("victim@gmail.com");
	});

	it("leaves an address with no + or dot in its local part as it is", () => {
		expect(mailboxForm("reader@example.com")).toBe("reader@example.com");
	});

	it("keeps the dots at every other domain, where they tell people apart", () => {
		expect(mailboxForm("john.smith@corp.com")).toBe("john.smith@corp.com");
		expect(mailboxForm("a.b@gmail.example.co.uk")).toBe(
			"a.b@gmail.example.co.uk",
		);
	});

	it("gives an empty local part when nothing is left of it", () => {
		expect(mailboxForm("...@gmail.com")).toBe("@gmail.com");
		expect(mailboxForm(".+x@gmail.com")).toBe("@gmail.com");
	});

	it("reads googlemail.com as gmail.com, which delivers to the same mailbox", () => {
		expect(mailboxForm("V.ictim+1@GoogleMail.com")).toBe("victim@gmail.com");
	});

	it("reads a domain written in Unicode or full-width letters as its ASCII form", () => {
		expect(mailboxForm("v.ictim@ｇｍａｉｌ.com")).toBe("victim@gmail.com");
		expect(mailboxForm("reader@bücher.example")).toBe(
			"reader@xn--bcher-kva.example",
		);
	});

	it("reads a domain with trailing dots, however they are written, as the domain", () => {
		expect(mailboxForm("v.ictim@gmail.com。")).toBe("victim@gmail.com");
		expect(mailboxForm("v.ictim@googlemail.com｡｡")).toBe("victim@gmail.com");
	});

	it("keeps a domain the host parser refuses as it was written, lowercased", () => {
		expect(mailboxForm("reader@exa%mple.com")).toBe("reader@exa%mple.com");
	});
});
