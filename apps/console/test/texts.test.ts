// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
import { TEXTS } from "@console/texts";
import { catalogProblems, LOCALES } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

/** Make a text safe as a literal part of a regular expression. */
function literal(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Make a pattern for whole words of a list, in a text with letters of each language. */
function wholeWords(words: string, flags: string): RegExp {
	return new RegExp(`(?<![\\p{L}\\p{N}_])(${words})(?![\\p{L}\\p{N}_])`, flags);
}

/**
 * Internal nouns that name how the system is built, in English and in Spanish, in each letter
 * case. A text of the console must name what the owner sees and does.
 */
const BANNED_WORDS = wholeWords(
	"grant(s|ed)?|leases?|isolates?|slots?|feed|registry|cursors?|epochs?|revisions?|lower bound|listed page|packed export|snapshots?|blobs?|garbage collection|p95|concesi[óo]n(es)?|arrendamientos?|ranuras?|época|revisi[óo]n(es)?|cota inferior|instantáneas?|recolección de basura",
	"iu",
);

/** Internal short names. Their letter case counts: "rest" is also a plain English word. */
const BANNED_NAMES = wholeWords("GC|REST|MCP", "u");

/**
 * Give the first internal noun of a text, or `null`. A placeholder such as `{rest}` is a name
 * in the code and not a text, so it does not count.
 */
function internalNoun(text: string): string | null {
	const shown = text.replace(/\{\w+\}/g, "");
	return (BANNED_WORDS.exec(shown) ?? BANNED_NAMES.exec(shown))?.[0] ?? null;
}

/** A key of a help tip: one part of the key is `help`. */
const HELP_KEY = /(^|\.)help(\.|$)/;

describe("console catalog", () => {
	it("has every text in every language with the same placeholders", () => {
		expect(catalogProblems(TEXTS)).toEqual([]);
	});

	it("does not say that nothing changed for a refusal that can follow a change that ran", () => {
		// A browser can send a change again after its connection dropped. The first copy ran,
		// and the second copy finds that the selection is gone.
		for (const key of [
			"error.records_changed",
			"error.import_changed",
		] as const) {
			expect(TEXTS.en[key]).not.toMatch(/nothing/i);
			expect(TEXTS.es[key]).not.toMatch(/nada|ningún/i);
		}
	});

	it("has no internal noun outside the help tips and the diagnostics", () => {
		// The owner sees these words only in a help tip, which gives the technical name after the
		// plain one, and in the Diagnostics of the Measurements.
		const found = (["en", "es"] as const).flatMap((locale) =>
			Object.entries(TEXTS[locale])
				.filter(
					([key]) => !HELP_KEY.test(key) && !key.startsWith("measure.diag."),
				)
				.flatMap(([key, text]) => {
					const noun = internalNoun(text);
					return noun === null ? [] : [`${locale} ${key}: ${noun}`];
				}),
		);
		expect(found).toEqual([]);
	});

	it("finds an internal noun, and not a placeholder with its name", () => {
		expect(internalNoun("Read slots in use")).toBe("slots");
		expect(internalNoun("Ranuras de lectura en uso")).toBe("Ranuras");
		expect(internalNoun("The grant is no longer live.")).toBe("grant");
		expect(internalNoun("REST {rest}, MCP {mcp}")).toBe("REST");
		expect(internalNoun("Sync response time (P95)")).toBe("P95");
		expect(internalNoun("{p95} or less, {rest} for the rest")).toBeNull();
		expect(internalNoun("The browser did not allow the copy.")).toBeNull();
		expect(internalNoun("Espera tu aprobación.")).toBeNull();
		expect(HELP_KEY.test("clients.help.active")).toBe(true);
		expect(HELP_KEY.test("measure.p95.help")).toBe(true);
		expect(HELP_KEY.test("common.help")).toBe(true);
		expect(HELP_KEY.test("measure.helper")).toBe(false);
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
		// A key that the code builds from one value has a fixed start and a fixed end, such as
		// `clients.${confirm}.title`. The value is one part of the key, so it has no dot. A fixed
		// start alone is not proof: it hid keys that no code used.
		const built = [
			...source.matchAll(/`([a-z][\w.]*\.)\$\{[^}`]+\}([\w.]*)`/g),
		].map(
			(match) =>
				new RegExp(
					`^${literal(match[1] ?? "")}[^.]+${literal(match[2] ?? "")}$`,
				),
		);
		const unused = Object.keys(TEXTS.en).filter((key) => {
			const base = key.replace(/\.(one|other)$/, "");
			return (
				!source.includes(`"${key}"`) &&
				!source.includes(`"${base}"`) &&
				!built.some((pattern) => pattern.test(key) || pattern.test(base))
			);
		});
		expect(unused).toEqual([]);
	});
});
