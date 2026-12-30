import {
	catalogProblems,
	DEFAULT_LOCALE_ID,
	defineCatalog,
	findLocale,
	isLocaleId,
	LOCALE_COOKIE,
	LOCALES,
	negotiateLocale,
	selectPlural,
	translate,
} from "@ui/i18n";
import { THEME_COOKIE } from "@ui/themes/registry";
import { describe, expect, it } from "vitest";

/** Small catalog for the tests. */
const catalog = defineCatalog(
	{
		title: "Clients",
		greeting: "Hello, {name}",
		range: "{from} to {to}",
	},
	{
		es: {
			title: "Clientes",
			greeting: "Hola, {name}",
			range: "{from} a {to}",
		},
	},
);

describe("locale registry", () => {
	it("has English as the default and Spanish", () => {
		expect(LOCALES.map((locale) => locale.id)).toEqual(
			expect.arrayContaining(["en", "es"]),
		);
		expect(DEFAULT_LOCALE_ID).toBe("en");
		expect(findLocale("es")?.label).toBe("Español");
		expect(findLocale("en")?.label).toBe("English");
	});

	it("has unique ids that are lower-case language tags", () => {
		const ids = LOCALES.map((locale) => locale.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of ids) expect(id).toMatch(/^[a-z]{2,3}$/);
	});

	it("accepts only a registered id", () => {
		expect(isLocaleId("es")).toBe(true);
		expect(isLocaleId("ES")).toBe(false);
		expect(isLocaleId("fr")).toBe(false);
		expect(isLocaleId("toString")).toBe(false);
		expect(isLocaleId(undefined)).toBe(false);
		expect(isLocaleId(7)).toBe(false);
	});

	it("has cookie names that are different and safe", () => {
		expect(LOCALE_COOKIE).toBe("vw-locale");
		expect(THEME_COOKIE).toBe("vw-theme");
	});
});

describe("negotiateLocale", () => {
	it("gives the default without a header", () => {
		expect(negotiateLocale(undefined)).toBe("en");
		expect(negotiateLocale(null)).toBe("en");
		expect(negotiateLocale("")).toBe("en");
	});

	it("matches the primary subtag without regard to case", () => {
		expect(negotiateLocale("es-MX,es;q=0.9,en;q=0.8")).toBe("es");
		expect(negotiateLocale("ES")).toBe("es");
		expect(negotiateLocale("en-GB")).toBe("en");
	});

	it("uses the quality values, not the order", () => {
		expect(negotiateLocale("en;q=0.5, es;q=0.9")).toBe("es");
		expect(negotiateLocale("fr, es;q=0.4, en;q=0.6")).toBe("en");
	});

	it("keeps the first of two equal qualities", () => {
		expect(negotiateLocale("es, en")).toBe("es");
		expect(negotiateLocale("en, es")).toBe("en");
	});

	it("ignores a language with a quality of zero", () => {
		expect(negotiateLocale("es;q=0, fr")).toBe("en");
	});

	it("gives the default for an unknown language or a bad header", () => {
		expect(negotiateLocale("fr-FR, de;q=0.8")).toBe("en");
		expect(negotiateLocale("*")).toBe("en");
		expect(negotiateLocale(";;;,,,q=")).toBe("en");
		expect(negotiateLocale("es;q=abc")).toBe("en");
	});

	it("reads only the start of a very long header", () => {
		const header = `${"fr,".repeat(5000)}es`;
		expect(negotiateLocale(header)).toBe("en");
	});
});

describe("translate", () => {
	it("gives the text of the locale", () => {
		expect(translate(catalog, "en", "title")).toBe("Clients");
		expect(translate(catalog, "es", "title")).toBe("Clientes");
	});

	it("puts each value in its place", () => {
		expect(translate(catalog, "es", "greeting", { name: "Ana" })).toBe(
			"Hola, Ana",
		);
		expect(translate(catalog, "en", "range", { from: 1, to: 10 })).toBe(
			"1 to 10",
		);
	});

	it("does not read a placeholder inside a value", () => {
		expect(translate(catalog, "en", "range", { from: "{to}", to: "x" })).toBe(
			"{to} to x",
		);
	});

	it("keeps a placeholder without a value", () => {
		expect(translate(catalog, "en", "greeting")).toBe("Hello, {name}");
	});

	it("gives plain text and does not escape", () => {
		expect(translate(catalog, "en", "greeting", { name: "<b>" })).toBe(
			"Hello, <b>",
		);
	});
});

describe("selectPlural", () => {
	it("selects the form of the count", () => {
		const forms = { one: "1 client", other: "many clients" };
		expect(selectPlural("en", 1, forms)).toBe("1 client");
		expect(selectPlural("en", 0, forms)).toBe("many clients");
		expect(selectPlural("es", 2, forms)).toBe("many clients");
	});
});

describe("catalogProblems", () => {
	it("finds no problem in a complete catalog", () => {
		expect(catalogProblems(catalog)).toEqual([]);
	});

	it("finds a missing key, an empty text and different placeholders", () => {
		const broken = {
			en: { a: "A {x}", b: "B", c: "C" },
			es: { a: "A {y}", b: "" },
		} as unknown as Parameters<typeof catalogProblems>[0];
		expect(catalogProblems(broken)).toEqual([
			"es.a: placeholders differ from en",
			"es.b: empty text",
			"es.c: missing",
		]);
	});

	it("finds a key that the default locale does not have", () => {
		const broken = {
			en: { a: "A" },
			es: { a: "A", z: "Z" },
		} as unknown as Parameters<typeof catalogProblems>[0];
		expect(catalogProblems(broken)).toEqual(["es.z: not in en"]);
	});
});
