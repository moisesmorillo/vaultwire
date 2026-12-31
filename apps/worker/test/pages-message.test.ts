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
	it("gives a client that does not prefer HTML the same bytes and headers, with Vary: Accept", async () => {
		for (const accept of [undefined, "*/*", "application/json", "text/plain"]) {
			const response = plain("Unauthorized", 401, {
				"x-test": "kept",
				"www-authenticate": "Bearer",
			});
			const before = Array.from(response.headers);
			const result = await withMessagePage(
				request(accept === undefined ? {} : { accept }),
				response,
			);
			expect(result.status).toBe(401);
			expect(Array.from(result.headers)).toEqual(
				[...before, ["vary", "Accept"]].sort(),
			);
			expect(new Uint8Array(await result.arrayBuffer())).toEqual(
				new TextEncoder().encode("Unauthorized"),
			);
		}
	});

	it("adds Accept to a Vary value of the plain response one time", async () => {
		for (const [vary, expected] of [
			["Origin", "Origin, Accept"],
			["accept, Origin", "accept, Origin"],
			["*", "*"],
		]) {
			const result = await withMessagePage(
				request({ accept: "*/*" }),
				plain("404 Not Found", 404, { vary }),
			);
			expect(result.headers.get("vary")).toBe(expected);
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

	it.each([
		["too long", "x".repeat(301)],
		["empty", ""],
		["not known", 'Odd <img src=x onerror="alert(1)"> & more'],
		["a binding refusal with other text", "Memory binding refused: <b>x</b>"],
		["a name of Object.prototype", "constructor"],
		["a known text with more text", "Unauthorized\n"],
	])(
		"keeps the bytes, the status and the headers of a body that is %s",
		async (_label, text) => {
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
			expect(result.headers.get("vary")).toBe("Accept");
			expect(await result.text()).toBe(text);
		},
	);

	it("does not read more of a body than the limit", async () => {
		let pulls = 0;
		const body = new ReadableStream<Uint8Array>({
			/** Give one chunk of 1024 bytes for each read, 50 times, and count the reads. */
			pull(controller) {
				pulls++;
				if (pulls > 50) controller.close();
				else controller.enqueue(new Uint8Array(1024).fill(120));
			},
		});
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }),
			new Response(body, {
				status: 500,
				headers: { "content-type": "text/plain" },
			}),
		);
		// The decision needs one chunk. The stream is still there for the client.
		expect(pulls).toBeLessThan(5);
		expect(result.headers.get("content-type")).toBe("text/plain");
		expect((await result.arrayBuffer()).byteLength).toBe(50 * 1024);
	});

	it("does not read a body whose Content-Length is over the limit", async () => {
		const response = plain("x".repeat(400), 500, { "content-length": "400" });
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }),
			response,
		);
		expect(response.bodyUsed).toBe(false);
		expect(await result.text()).toBe("x".repeat(400));
	});

	it.each(["text/plainx", "text/plain-custom", "text/plain+x; charset=utf-8"])(
		"leaves a response of the media type %s as it is",
		async (type) => {
			const response = new Response("Unauthorized", {
				status: 401,
				headers: { "content-type": type },
			});
			expect(
				await withMessagePage(request({ accept: BROWSER_ACCEPT }), response),
			).toBe(response);
		},
	);

	it.each([
		"text/plain",
		"TEXT/Plain ; charset=UTF-8",
		"text/plain;charset=UTF-8",
	])("reads the media type %s as plain text", async (type) => {
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }),
			new Response("Unauthorized", {
				status: 401,
				headers: { "content-type": type },
			}),
		);
		expect(result.headers.get("content-type")).toBe("text/html; charset=utf-8");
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

	it("escapes a body that the catalog does not know when a caller renders it", () => {
		const html = renderMessagePage({
			locale: "en",
			theme: null,
			status: 418,
			text: 'Odd <img src=x onerror="alert(1)"> & more',
		});
		expect(html).toContain(
			"<h1>Odd &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; more</h1>",
		);
		expect(html).not.toContain("<img");
		expect(html).toContain("Go back and try again.");
	});

	it("shows a refused memory binding as a styled page to a browser", async () => {
		const result = await withMessagePage(
			request({ accept: BROWSER_ACCEPT }, "POST"),
			plain("Memory binding refused: alias_conflict", 400),
		);
		expect(result.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(await result.text()).toContain(
			"<h1>Memory binding refused: alias_conflict</h1>",
		);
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
