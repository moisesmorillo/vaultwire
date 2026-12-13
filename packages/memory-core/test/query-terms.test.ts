import { extractQueryTerms } from "@memory-core/query-terms";
import { describe, expect, it } from "vitest";

/** Build a fake token at run time, so no literal secret shape sits in the repository. */
function fakeToken(prefix: string, length: number): string {
	return prefix + "aB3".repeat(length).slice(0, length);
}

describe("extractQueryTerms", () => {
	it("keeps identifiers, file names, keys and error codes", () => {
		const terms = extractQueryTerms(
			"Why does normalizeGitRemote fail in apps/worker/src/index.ts with ENOENT for OAB-76 and memory_capture?",
		);
		expect(terms).not.toBeNull();
		for (const term of [
			"normalizeGitRemote",
			"apps/worker/src/index.ts",
			"ENOENT",
			"OAB-76",
			"memory_capture",
		])
			expect(terms?.split(" ")).toContain(term);
	});

	it("keeps content words in Spanish and English but not stop words", () => {
		const terms = extractQueryTerms(
			"¿Por qué falla la sincronización del plugin?",
		);
		expect(terms?.split(" ")).toContain("sincronización");
		expect(terms?.split(" ")).toContain("plugin");
		expect(terms?.split(" ")).not.toContain("por");
		expect(terms?.split(" ")).not.toContain("la");
	});

	it("never forwards URLs or absolute paths", () => {
		const terms = extractQueryTerms(
			"Use https://example.com/x?y=1 and /Users/someone/private/notes.md or ~/secret.txt then fix parseRemote",
		);
		expect(terms).toBe("parseRemote");
	});

	it("sends nothing when the prompt holds a secret or a URL with credentials", () => {
		expect(
			extractQueryTerms(`Use ${fakeToken("ghp_", 36)} then fix parseRemote`),
		).toBeNull();
		expect(
			extractQueryTerms(
				"Clone https://user:pw@example.com/x then fix parseRemote",
			),
		).toBeNull();
	});

	it("returns null when nothing safe remains", () => {
		expect(extractQueryTerms("ok, do it")).toBeNull();
		expect(extractQueryTerms("")).toBeNull();
		expect(extractQueryTerms(fakeToken("ghp_", 36))).toBeNull();
	});

	it("caps the terms at 512 UTF-8 bytes on a term boundary", () => {
		const prompt = Array.from(
			{ length: 200 },
			(_, index) => `identifierNumber${index}`,
		).join(" ");
		const terms = extractQueryTerms(prompt) ?? "";
		expect(new TextEncoder().encode(terms).byteLength).toBeLessThanOrEqual(512);
		expect(
			terms.split(" ").every((term) => /^identifierNumber\d+$/.test(term)),
		).toBe(true);
	});

	it("drops duplicates without regard to case", () => {
		expect(extractQueryTerms("parseRemote PARSEREMOTE parseRemote")).toBe(
			"parseRemote",
		);
	});

	it("sends no query when the whole prompt holds a secret assignment", () => {
		expect(extractQueryTerms("password = MySecretPass1")).toBeNull();
		expect(
			extractQueryTerms("fix parseRemote, the api_key: MySecretPass1"),
		).toBeNull();
	});

	it("drops the term after a secret label", () => {
		for (const label of [
			"password",
			"passwd",
			"pwd",
			"token",
			"secret",
			"key",
			"api_key",
		]) {
			const terms = extractQueryTerms(
				`fix parseRemote, my ${label} is MySecretPass1 and the ${label} MyOtherPass2`,
			);
			expect(terms, label).not.toBeNull();
			expect(terms, label).not.toContain("MySecretPass1");
			expect(terms, label).not.toContain("MyOtherPass2");
			expect(terms?.split(" "), label).toContain("parseRemote");
		}
	});

	it("refuses a mixed-case path-like term without an extension", () => {
		const key = `${"aB3".repeat(2)}/K7MDENG/${"aB3".repeat(3)}`;
		const terms = extractQueryTerms(
			`fix parseRemote with ${key} in apps/worker/src and src/Memory/Recall.ts`,
		);
		expect(terms).not.toContain(key);
		expect(terms?.split(" ")).toEqual(
			expect.arrayContaining([
				"parseRemote",
				"apps/worker/src",
				"src/Memory/Recall.ts",
			]),
		);
		expect(extractQueryTerms("wJalrXUtnFEMI/K7MDENG")).toBeNull();
	});
});
