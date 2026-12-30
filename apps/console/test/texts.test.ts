import { TEXTS } from "@console/texts";
import { catalogProblems, LOCALES } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

describe("console catalog", () => {
	it("has every text in every language with the same placeholders", () => {
		expect(catalogProblems(TEXTS)).toEqual([]);
	});

	it("gives each counted text both plural forms", () => {
		const keys = Object.keys(TEXTS.en);
		const lonely = keys.filter(
			(key) =>
				(key.endsWith(".one") && !keys.includes(`${key.slice(0, -4)}.other`)) ||
				(key.endsWith(".other") && !keys.includes(`${key.slice(0, -6)}.one`)),
		);
		expect(lonely).toEqual([]);
	});

	it("translates every text that is a sentence", () => {
		const same = Object.entries(TEXTS.en)
			.filter(([key, text]) => {
				const other = (TEXTS.es as Record<string, string>)[key];
				return other === text && /[a-z]{4,} [a-z]{4,}/.test(text);
			})
			.map(([key]) => key);
		expect(same).toEqual([]);
		expect(LOCALES.map((locale) => locale.id)).toEqual(["en", "es"]);
	});
});
