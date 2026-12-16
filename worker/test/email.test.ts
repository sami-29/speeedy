import { describe, expect, it } from "vitest";
import { mailboxForm } from "../src/email";

describe("mailboxForm (issue 97)", () => {
	it("drops the dots of the local part, as Gmail does", () => {
		expect(mailboxForm("v.ic.tim@gmail.com")).toBe("victim@gmail.com");
	});

	it("drops a +tag", () => {
		expect(mailboxForm("victim+1@gmail.com")).toBe("victim@gmail.com");
		expect(mailboxForm("victim+a+b@gmail.com")).toBe("victim@gmail.com");
	});

	it("drops both together, and lowercases", () => {
		expect(mailboxForm("V.Ictim+News@GMail.com")).toBe("victim@gmail.com");
	});

	it("leaves an address with no + or dot in its local part as it is", () => {
		expect(mailboxForm("reader@example.com")).toBe("reader@example.com");
	});

	it("keeps the dots of the domain", () => {
		expect(mailboxForm("a.b@mail.example.co.uk")).toBe("ab@mail.example.co.uk");
	});

	it("gives an empty local part when nothing is left of it", () => {
		expect(mailboxForm("...@gmail.com")).toBe("@gmail.com");
		expect(mailboxForm(".+x@gmail.com")).toBe("@gmail.com");
	});
});
