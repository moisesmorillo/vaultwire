// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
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

	it("has no text that the application does not use", async () => {
		const directory = new URL("../src/", import.meta.url);
		const names = (await readdir(directory, { recursive: true })).filter(
			(name) => /\.tsx?$/.test(name) && name !== "texts.ts",
		);
		const sources = await Promise.all(
			names.map((name) => readFile(new URL(name, directory), "utf8")),
		);
		// The Worker uses the document texts before the application starts.
		sources.push(
			await readFile(
				new URL("../../worker/src/transport/owner-app.ts", import.meta.url),
				"utf8",
			),
		);
		const source = sources.join("\n");
		// A key that the code builds from a value starts with a fixed text, such as `error.`.
		const built = [...source.matchAll(/`([a-z][\w.]*\.)\$\{/g)].map(
			(match) => match[1] ?? "",
		);
		const unused = Object.keys(TEXTS.en).filter((key) => {
			const base = key.replace(/\.(one|other)$/, "");
			return (
				!source.includes(`"${key}"`) &&
				!source.includes(`"${base}"`) &&
				!built.some((prefix) => key.startsWith(prefix))
			);
		});
		expect(unused).toEqual([]);
	});
});
