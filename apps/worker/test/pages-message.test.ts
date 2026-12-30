import { pageCsp } from "@worker/transport/pages/headers";
import {
	KNOWN_MESSAGES,
	renderMessagePage,
	withMessagePage,
} from "@worker/transport/pages/message";
import { describe, expect, it } from "vitest";

/** `Accept` header of a browser navigation. */
const BROWSER_ACCEPT =
	"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

/** A request to a synthetic URL with the given headers. */
function request(headers: Record<string, string>, method = "GET"): Request {
	return new Request("https://service.test/authorize", { method, headers });
}

/** A plain-text error response as Hono makes it. */
function plain(text: string, status: number, headers = {}): Response {
	return new Response(text, {
		status,
		headers: { "content-type": "text/plain; charset=UTF-8", ...headers },
	});
}

describe("message page for a plain-text error", () => {
	it("returns the same response object to a client that does not prefer HTML", async () => {
		for (const accept of [undefined, "*/*", "application/json", "text/plain"]) {
			const response = plain("Unauthorized", 401);
			const result = await withMessagePage(
				request(accept === undefined ? {} : { accept }),
				response,
			);
			expect(result).toBe(response);
			expect(await result.text()).toBe("Unauthorized");
		}
	});

	it.each([
		["a success", () => plain("OK", 200)],
		["a redirect", () => new Response(null, { status: 302 })],
		["JSON", () => Response.json({ error: "x" }, { status: 400 })],
		[
			"HTML",
			() =>
				new Response("<p>x</p>", {
					status: 400,
					headers: { "content-type": "text/html; charset=utf-8" },
				}),
		],
		[
			"a response without a content type",
			() => new Response(null, { status: 404 }),
		],
	])("returns %s as it is to a browser", async (_label, make) => {
		const response = make();
		expect(
			await withMessagePage(request({ accept: BROWSER_ACCEPT }), response),
		).toBe(response);
	});

	it("leaves a HEAD and a PUT response as they are", async () => {
		for (const method of ["HEAD", "PUT", "DELETE"]) {
			const response = plain("Unauthorized", 401);
			expect(
				await withMessagePage(
					request({ accept: BROWSER_ACCEPT }, method),
					response,
				),
			).toBe(response);
		}
	});

	it("keeps the bytes, the status and the headers of a body that is too long or empty", async () => {
		for (const text of ["x".repeat(301), ""]) {
			const result = await withMessagePage(
				request({ accept: BROWSER_ACCEPT }),
				plain(text, 500, { "x-test": "kept" }),
			);
			expect(result.status).toBe(500);
			expect(result.headers.get("content-type")).toBe(
				"text/plain; charset=UTF-8",
			);
			expect(result.headers.get("x-test")).toBe("kept");
			expect(result.headers.get("content-security-policy")).toBeNull();
			expect(await result.text()).toBe(text);
		}
	});

	it("gives a browser the page with the same status and message, and strict headers", async () => {
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }, "POST"),
			plain("Invalid or expired consent", 400, {
				"x-test": "kept",
				"content-length": "26",
			}),
		);
		expect(result.status).toBe(400);
		expect(result.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(result.headers.get("content-security-policy")).toBe(
			pageCsp({ images: true }),
		);
		expect(result.headers.get("x-content-type-options")).toBe("nosniff");
		expect(result.headers.get("x-frame-options")).toBe("DENY");
		expect(result.headers.get("referrer-policy")).toBe("no-referrer");
		expect(result.headers.get("cache-control")).toBe("no-store");
		expect(result.headers.get("vary")).toBe("Accept, Accept-Language, Cookie");
		expect(result.headers.get("x-test")).toBe("kept");
		expect(result.headers.get("content-length")).toBeNull();
		const html = await result.text();
		expect(html).toContain('<html lang="en">');
		expect(html).toContain(
			"<title>Invalid or expired consent · Vaultwire</title>",
		);
		expect(html).toContain("<h1>Invalid or expired consent</h1>");
		expect(html).toContain(
			"This request is too old or was already used. Start a new request from the application.",
		);
		expect(html).toContain('<p class="vw-mono">HTTP status 400</p>');
		expect(html).not.toMatch(/<script|<form|\sstyle="/);
	});

	it("keeps the Vary value of the plain response beside its own", async () => {
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }),
			plain("Unauthorized", 401, { vary: "Origin, accept" }),
		);
		expect(result.headers.get("vary")).toBe(
			"Origin, accept, Accept-Language, Cookie",
		);
	});

	it("uses the language and the theme of the request", async () => {
		const result = await withMessagePage(
			request({
				accept: BROWSER_ACCEPT,
				"accept-language": "es",
				cookie: "vw-theme=argus",
			}),
			plain("Unauthorized", 401),
		);
		const html = await result.text();
		expect(html).toContain('<html lang="es" data-vw-theme="argus">');
		expect(html).toContain("<h1>No autorizado</h1>");
		expect(html).toContain('<p class="vw-mono">Estado HTTP 401</p>');
		expect(html).not.toContain("Unauthorized");
	});

	it("shows the reason of a refused memory binding as data", async () => {
		const html = renderMessagePage({
			locale: "es",
			theme: null,
			status: 400,
			text: "Memory binding refused: alias_conflict",
		});
		expect(html).toContain(
			"<h1>Vínculo de memoria rechazado: alias_conflict</h1>",
		);
		expect(html).toContain(
			"No se concedió nada. Revisa el proyecto y luego inicia una solicitud nueva desde la aplicación.",
		);
	});

	it("escapes a body that the catalog does not know and gives a general next step", async () => {
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }),
			plain('Odd <img src=x onerror="alert(1)"> & more', 418),
		);
		expect(result.status).toBe(418);
		const html = await result.text();
		expect(html).toContain(
			"<h1>Odd &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; more</h1>",
		);
		expect(html).not.toContain("<img");
		expect(html).toContain("Go back and try again.");
	});

	it("does not read a body that looks like a binding refusal with other text", () => {
		const html = renderMessagePage({
			locale: "en",
			theme: null,
			status: 400,
			text: "Memory binding refused: <b>x</b>",
		});
		expect(html).toContain(
			"<h1>Memory binding refused: &lt;b&gt;x&lt;/b&gt;</h1>",
		);
		expect(html).toContain("Go back and try again.");
	});

	it("knows each plain error body of the consent flow and of the entry", () => {
		expect(Object.keys(KNOWN_MESSAGES).sort()).toEqual(
			[
				"404 Not Found",
				"Internal Server Error",
				"Invalid authorization request",
				"Invalid consent",
				"Invalid consent decision",
				"Invalid consent scopes",
				"Invalid or expired consent",
				"Not found",
				"OAuth is not configured",
				"Unauthorized",
				"Vault object name is not configured",
			].sort(),
		);
		// A body is looked up as an own key, so a name of Object.prototype is not a message.
		const html = renderMessagePage({
			locale: "en",
			theme: null,
			status: 400,
			text: "constructor",
		});
		expect(html).toContain("<h1>constructor</h1>");
	});
});
