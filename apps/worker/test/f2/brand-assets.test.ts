import { env, SELF } from "cloudflare:test";
import productionWorker from "@worker/index";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import { describe, expect, it } from "vitest";

/** Configured public origin of the F2 Worker test configuration. */
const ORIGIN = "https://service.test";

/** Eight-byte signature that starts every PNG file. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Read the big-endian IHDR width and height that follow the PNG signature. */
function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	expect(new TextDecoder().decode(bytes.subarray(12, 16))).toBe("IHDR");
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Assert the shared public static asset headers on one response. */
function expectPublicAssetHeaders(response: Response): void {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("set-cookie")).toBeNull();
}

describe("public brand assets", () => {
	it("serves the PNG icon without authentication for GET and headers only for HEAD", async () => {
		const get = await SELF.fetch(`${ORIGIN}/favicon.png`);
		expectPublicAssetHeaders(get);
		expect(get.headers.get("content-type")).toBe("image/png");
		const bytes = new Uint8Array(await get.arrayBuffer());
		expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
		expect(pngDimensions(bytes)).toEqual({ width: 512, height: 512 });

		const head = await SELF.fetch(`${ORIGIN}/favicon.png`, { method: "HEAD" });
		expectPublicAssetHeaders(head);
		expect(head.headers.get("content-type")).toBe("image/png");
		expect(await head.text()).toBe("");
	});

	it("serves the SVG icon without authentication for GET and headers only for HEAD", async () => {
		const get = await SELF.fetch(`${ORIGIN}/favicon.svg`);
		expectPublicAssetHeaders(get);
		expect(get.headers.get("content-type")).toMatch(/^image\/svg\+xml\b/);
		const svg = await get.text();
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg).toContain('aria-label="Vaultwire"');

		const head = await SELF.fetch(`${ORIGIN}/favicon.svg`, { method: "HEAD" });
		expectPublicAssetHeaders(head);
		expect(await head.text()).toBe("");
	});

	it("ignores the query string and keeps an exact path match", async () => {
		const response = await SELF.fetch(`${ORIGIN}/favicon.png?v=1`);
		expectPublicAssetHeaders(response);
		expect(response.headers.get("content-type")).toBe("image/png");
		await response.body?.cancel();
	});

	it.each(["POST", "PUT", "DELETE", "PATCH"])(
		"does not serve an asset for %s",
		async (method) => {
			for (const path of ["/favicon.png", "/favicon.svg"]) {
				const response = await SELF.fetch(`${ORIGIN}${path}`, { method });
				expect(response.status).not.toBe(200);
				expect(response.headers.get("content-type") ?? "").not.toMatch(
					/^image\//,
				);
				await response.body?.cancel();
			}
		},
	);

	it.each([
		"/favicon.ico",
		"/favicon.png/",
		"/favicon",
		"/FAVICON.PNG",
		"/favicon.svg/",
		"/assets/favicon.png",
	])("does not serve %s as a public asset", async (path) => {
		const response = await SELF.fetch(`${ORIGIN}${path}`);
		expect(response.status).not.toBe(200);
		expect(response.headers.get("content-type") ?? "").not.toMatch(/^image\//);
		await response.body?.cancel();
	});

	it("returns 404 for a request whose origin differs from the service origin", async () => {
		for (const path of ["/favicon.png", "/favicon.svg"]) {
			const response = await SELF.fetch(`https://other.test${path}`);
			expect(response.status).toBe(404);
			await response.body?.cancel();
		}
	});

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

describe("MCP server branding", () => {
	it("advertises title, description, website, and icons from the service origin", async () => {
		const { token } = await issueToken("vault:read");
		const response = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-11-25",
				capabilities: {},
				clientInfo: { name: "branding-test", version: "1" },
			},
		});
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			result?: {
				protocolVersion?: string;
				serverInfo?: Record<string, unknown>;
			};
		};
		expect(body.result?.protocolVersion).toBe("2025-11-25");
		expect(body.result?.serverInfo).toMatchObject({
			name: "vaultwire",
			title: "Vaultwire",
			websiteUrl: ORIGIN,
			icons: [
				{
					src: `${ORIGIN}/favicon.png`,
					mimeType: "image/png",
					sizes: ["512x512"],
				},
				{
					src: `${ORIGIN}/favicon.svg`,
					mimeType: "image/svg+xml",
					sizes: ["any"],
				},
			],
		});
		expect(body.result?.serverInfo?.description).toBe(
			"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.",
		);
	});

	it("advertises the configured title and description and keeps the name", async () => {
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
						protocolVersion: "2025-11-25",
						capabilities: {},
						clientInfo: { name: "branding-test", version: "1" },
					},
				}),
			}),
			{
				...env,
				MCP_SERVER_TITLE: " Team Vault ",
				MCP_SERVER_DESCRIPTION: "A shared vault for agents.",
			},
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			result?: { serverInfo?: Record<string, unknown> };
		};
		expect(body.result?.serverInfo).toMatchObject({
			name: "vaultwire",
			title: "Team Vault",
			description: "A shared vault for agents.",
			websiteUrl: ORIGIN,
		});
	});
});
