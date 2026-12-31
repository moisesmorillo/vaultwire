import { prefersHtml } from "@worker/transport/pages/accept";
import {
	PREFERENCE_VARY,
	readPagePreferences,
} from "@worker/transport/pages/preferences";
import { describe, expect, it } from "vitest";

describe("HTML preference of an error response", () => {
	it.each([
		// Navigation requests of Chrome, Safari and Firefox.
		"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
		"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
		"text/html",
		"TEXT/HTML; q=0.5, text/plain;q=0.4",
		"text/html, text/*;q=0.9, application/json;q=0.1",
	])("gives the styled page for %s", (accept) => {
		expect(prefersHtml(accept)).toBe(true);
	});

	it.each([
		null,
		"",
		"*/*",
		"text/*",
		"application/json",
		"text/plain",
		"text/html, text/plain",
		"text/html, application/json",
		"text/html;q=0.9, application/json",
		"text/html;q=0",
		"text/html;q=2",
		"text/html;q=1;q=0.5",
		"html",
		"application/json, text/event-stream",
	])("keeps the plain body for %s", (accept) => {
		expect(prefersHtml(accept)).toBe(false);
	});

	it("keeps the plain body when the length limit hides a higher preference", () => {
		const accept = `text/html;q=0.5,${"a/b,".repeat(260)}application/json`;
		expect(accept.length).toBeGreaterThan(1024);
		expect(prefersHtml(accept)).toBe(false);
		// The same ranges inside the limit give the same answer.
		expect(prefersHtml("text/html;q=0.5,a/b,application/json")).toBe(false);
	});

	it("does not read a media range inside a quoted parameter value", () => {
		expect(
			prefersHtml('application/example;note="a,text/html,b",text/plain;q=0.9'),
		).toBe(false);
		expect(
			prefersHtml('application/example;note="a\\",text/html,b",text/plain'),
		).toBe(false);
		// A quote that does not close makes the header ambiguous.
		expect(prefersHtml('text/html,application/example;note="a')).toBe(false);
	});

	it("does not match a range that has a media parameter", () => {
		expect(prefersHtml("text/html;level=2,text/plain;q=0.8")).toBe(false);
		expect(prefersHtml("text/html;q=0.9;level=2")).toBe(false);
		expect(prefersHtml('text/html;charset="utf-8"')).toBe(false);
		// A parameter on another range changes nothing for HTML.
		expect(
			prefersHtml("text/html,application/signed-exchange;v=b3;q=0.7"),
		).toBe(true);
	});

	it("reads only a bounded part of the header", () => {
		expect(prefersHtml(`${"a/b,".repeat(400)}text/html`)).toBe(false);
	});
});

/** Make request headers from a plain object. */
function headers(values: Record<string, string>): Headers {
	return new Headers(values);
}

describe("page preferences", () => {
	it("uses English and the system color scheme without a cookie or a header", () => {
		expect(readPagePreferences(headers({}))).toEqual({
			locale: "en",
			theme: null,
		});
	});

	it("selects the language from Accept-Language", () => {
		expect(
			readPagePreferences(headers({ "accept-language": "es-MX,es;q=0.9" })),
		).toEqual({ locale: "es", theme: null });
		expect(
			readPagePreferences(headers({ "accept-language": "fr, de;q=0.5" }))
				.locale,
		).toBe("en");
	});

	it("lets the vw-locale cookie win over Accept-Language", () => {
		expect(
			readPagePreferences(
				headers({ cookie: "a=1; vw-locale=en", "accept-language": "es" }),
			).locale,
		).toBe("en");
		expect(
			readPagePreferences(
				headers({ cookie: "vw-locale=es", "accept-language": "en" }),
			).locale,
		).toBe("es");
	});

	it("ignores a vw-locale cookie that is not a registered language", () => {
		expect(
			readPagePreferences(
				headers({ cookie: "vw-locale=fr", "accept-language": "es" }),
			).locale,
		).toBe("es");
	});

	it.each(["nox", "nova", "argus", "alba", "rose-pine", "rose-pine-dawn"])(
		"accepts the registered theme %s from the vw-theme cookie",
		(theme) => {
			expect(
				readPagePreferences(headers({ cookie: `x=y; vw-theme=${theme}` }))
					.theme,
			).toBe(theme);
		},
	);

	it.each([
		"vw-theme=midnight",
		'vw-theme=nox"><script>',
		"vw-theme=",
		"vw-theme=NOX",
		"xvw-theme=nox",
		"vw-theme = nox extra",
	])("refuses the theme cookie %s", (cookie) => {
		expect(readPagePreferences(headers({ cookie })).theme).toBeNull();
	});

	it("uses the first cookie of a name and reads a bounded part of the header", () => {
		expect(
			readPagePreferences(headers({ cookie: "vw-theme=nova; vw-theme=alba" }))
				.theme,
		).toBe("nova");
		expect(
			readPagePreferences(
				headers({ cookie: `${"a=b; ".repeat(2000)}vw-theme=nova` }),
			).theme,
		).toBeNull();
	});

	it("names the request headers that select the page", () => {
		expect(PREFERENCE_VARY).toBe("Accept-Language, Cookie");
	});
});
