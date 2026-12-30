import { env, SELF } from "cloudflare:test";
import productionWorker from "@worker/index";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Configured public origin of the F2 Worker test configuration. */
const ORIGIN = "https://service.test";

/**
 * Content Security Policy that the public home page must send, for the inline stylesheet of
 * `html`. The policy allows that one sheet by its hash and never `unsafe-inline`.
 */
async function homeCsp(html: string): Promise<string> {
	const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(style),
	);
	const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
	return `default-src 'none'; style-src 'sha256-${hash}'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/** Policy of the first GET in this file. HEAD responses have no body to hash. */
let observedCsp: string | null = null;

/** Owner-approved default MCP server description. */
const DESCRIPTION =
	"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.";

/** Assert the headers that GET and HEAD of the home page share. */
function expectHomeHeaders(response: Response): void {
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
	const policy = response.headers.get("content-security-policy") ?? "";
	expect(policy).toMatch(
		/^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/]{43}='; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/,
	);
	expect(policy).not.toContain("unsafe-inline");
	// The stylesheet is a constant, so each response has the same policy.
	observedCsp ??= policy;
	expect(policy).toBe(observedCsp);
	expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("x-frame-options")).toBe("DENY");
	expect(response.headers.get("referrer-policy")).toBe("no-referrer");
	expect(response.headers.get("set-cookie")).toBeNull();
	// The page is the same for each visitor, so a shared cache needs no `Vary`.
	expect(response.headers.get("vary")).toBeNull();
}

/** Return one request's status, content type, and body text for unchanged-route checks. */
async function snapshot(
	path: string,
	method: string,
): Promise<{ status: number; type: string | null; body: string }> {
	const response = await SELF.fetch(`${ORIGIN}${path}`, { method });
	return {
		status: response.status,
		type: response.headers.get("content-type"),
		body: await response.text(),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("public home page", () => {
	it("serves the title, description, and icon links for GET", async () => {
		const response = await SELF.fetch(`${ORIGIN}/`);
		expectHomeHeaders(response);
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(response.headers.get("content-length")).toBe(
			String(bytes.byteLength),
		);
		const html = new TextDecoder().decode(bytes);
		expect(html.startsWith("<!doctype html>")).toBe(true);
		expect(response.headers.get("content-security-policy")).toBe(
			await homeCsp(html),
		);
		expect(Array.from(html.matchAll(/<style\b/g))).toHaveLength(1);
		expect(html).not.toMatch(/\sstyle="/);
		expect(html).toContain('<html lang="en">');
		expect(html).toContain("<title>Vaultwire</title>");
		expect(html).toContain(
			`<meta name="description" content="${DESCRIPTION}">`,
		);
		expect(html).toContain("<h1>Vaultwire</h1>");
		expect(html).toContain(`<p>${DESCRIPTION}</p>`);
		expect(html).toContain(
			'<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
		);
		expect(html).toContain(
			'<link rel="icon" href="/favicon.png?v=1" type="image/png" sizes="512x512">',
		);
		expect(html).toContain(
			'<link rel="icon" href="/favicon.svg?v=1" type="image/svg+xml" sizes="any">',
		);
		expect(html).toContain(
			'<link rel="apple-touch-icon" href="/favicon.png?v=1">',
		);
		expect(html).not.toMatch(/<script/i);
		expect(html).not.toContain("/owner");
	});

	it("returns the same headers without a body for HEAD", async () => {
		const get = await SELF.fetch(`${ORIGIN}/`);
		const length = (await get.arrayBuffer()).byteLength;
		const head = await SELF.fetch(`${ORIGIN}/`, { method: "HEAD" });
		expectHomeHeaders(head);
		expect(head.headers.get("content-length")).toBe(String(length));
		expect(await head.text()).toBe("");
	});

	it("gives each visitor the same bytes, without regard to cookies or language", async () => {
		const plain = await SELF.fetch(`${ORIGIN}/`);
		const personal = await SELF.fetch(`${ORIGIN}/`, {
			headers: {
				cookie: "vw-theme=alba; vw-locale=es",
				"accept-language": "es-ES,es;q=0.9",
			},
		});
		expectHomeHeaders(personal);
		const html = await personal.text();
		expect(html).toBe(await plain.text());
		expect(html).toContain('<html lang="en">');
		// Without a theme attribute, the stylesheet follows the system color scheme.
		expect(html).toContain("@media (prefers-color-scheme: light)");
	});

	it("ignores the query string", async () => {
		const response = await SELF.fetch(`${ORIGIN}/?utm=1`);
		expectHomeHeaders(response);
		await response.body?.cancel();
	});

	it("escapes the configured title and description", async () => {
		const response = await productionWorker.fetch(new Request(`${ORIGIN}/`), {
			...env,
			MCP_SERVER_TITLE: ' Team <Vault> & "Co" ',
			MCP_SERVER_DESCRIPTION: "Notes for <b>agents</b> & 'friends'.",
		});
		expectHomeHeaders(response);
		const html = await response.text();
		expect(html).toContain(
			"<title>Team &lt;Vault&gt; &amp; &quot;Co&quot;</title>",
		);
		expect(html).toContain(
			'<meta name="description" content="Notes for &lt;b&gt;agents&lt;/b&gt; &amp; &#39;friends&#39;.">',
		);
		expect(html).not.toContain("<b>agents</b>");
		expect(html).not.toContain("<Vault>");
	});

	it("returns 404 for a request whose origin differs from the service origin", async () => {
		const response = await SELF.fetch("https://other.test/");
		expect(response.status).toBe(404);
		await response.body?.cancel();
	});

	it.each(["POST", "PUT", "DELETE", "PATCH"])(
		"keeps the existing 404 for %s on /",
		async (method) => {
			expect(await snapshot("/", method)).toEqual({
				status: 404,
				type: "text/plain; charset=UTF-8",
				body: "404 Not Found",
			});
		},
	);

	it.each(["/index.html", "//", "/home", "/favicon"])(
		"keeps the existing 404 for GET %s",
		async (path) => {
			expect(await snapshot(path, "GET")).toEqual({
				status: 404,
				type: "text/plain; charset=UTF-8",
				body: "404 Not Found",
			});
		},
	);

	it("keeps MCP, owner, and vault routes closed to anonymous requests", async () => {
		const mcp = await SELF.fetch(`${ORIGIN}/mcp`, { method: "POST" });
		expect(mcp.status).toBe(401);
		await mcp.body?.cancel();
		const vault = await SELF.fetch(`${ORIGIN}/v1/vault`);
		expect(vault.status).toBe(401);
		await vault.body?.cancel();
		const owner = await SELF.fetch(`${ORIGIN}/owner/clients`);
		expect(owner.status).toBe(401);
		await owner.body?.cancel();
	});
});

describe("MCP initialize log", () => {
	it("logs one sanitized initialize event through the production Worker", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const { token } = await issueToken("vault:read");
		const response = await productionWorker.fetch(
			new Request(`${ORIGIN}/mcp`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2099-01-01",
						capabilities: {},
						clientInfo: { name: "Log\u0007Test\u200b", version: "9.1" },
					},
				}),
			}),
			env,
		);
		expect(response.status).toBe(200);
		await response.body?.cancel();
		const events = info.mock.calls
			.map(([line]) => (typeof line === "string" ? line : ""))
			.filter((line) => line.includes("mcp_initialize"));
		expect(events).toHaveLength(1);
		expect(JSON.parse(events[0] ?? "")).toEqual({
			event: "mcp_initialize",
			protocol_version: "2025-11-25",
			requested_protocol_version: "2099-01-01",
			client_name: "LogTest",
			client_version: "9.1",
		});
		expect(events[0]).not.toContain(token);
	});
});
