import { env, SELF } from "cloudflare:test";
import productionWorker from "@worker/index";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import bundledIco from "@worker/transport/assets/vaultwire-icon.ico";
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

/** One ICONDIRENTRY: frame size in pixels and the PNG payload it points to. */
interface IcoFrame {
	width: number;
	height: number;
	png: Uint8Array;
}

/**
 * Parse an ICO container (ICONDIR, then one 16-byte ICONDIRENTRY per frame) and return each
 * frame's declared size and payload bytes. A width or height byte of 0 means 256 pixels.
 */
function icoFrames(bytes: Uint8Array): IcoFrame[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	expect(view.getUint16(0, true)).toBe(0);
	expect(view.getUint16(2, true)).toBe(1);
	const count = view.getUint16(4, true);
	return Array.from({ length: count }, (_, index) => {
		const entry = 6 + index * 16;
		const length = view.getUint32(entry + 8, true);
		const offset = view.getUint32(entry + 12, true);
		expect(offset + length).toBeLessThanOrEqual(bytes.byteLength);
		return {
			width: view.getUint8(entry) || 256,
			height: view.getUint8(entry + 1) || 256,
			png: bytes.subarray(offset, offset + length),
		};
	});
}

/** Content Security Policy that keeps the public SVG inert when opened directly. */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** Owner-approved default MCP server description. */
const DESCRIPTION =
	"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.";

/** Send one authenticated initialize request at the given client protocol version. */
async function initialize(
	protocolVersion: string,
): Promise<{ protocolVersion?: string; serverInfo?: Record<string, unknown> }> {
	const { token } = await issueToken("vault:read");
	const response = await postMcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion,
			capabilities: {},
			clientInfo: { name: "branding-test", version: "1" },
		},
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as {
		result?: { protocolVersion?: string; serverInfo?: Record<string, unknown> };
		error?: unknown;
	};
	expect(body.error).toBeUndefined();
	return body.result ?? {};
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
		expect(get.headers.get("content-length")).toBe(String(bytes.byteLength));
		expect(pngDimensions(bytes)).toEqual({ width: 512, height: 512 });

		const head = await SELF.fetch(`${ORIGIN}/favicon.png`, { method: "HEAD" });
		expectPublicAssetHeaders(head);
		expect(head.headers.get("content-type")).toBe("image/png");
		expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
		expect(await head.text()).toBe("");
	});

	it("serves the SVG icon without authentication for GET and headers only for HEAD", async () => {
		const get = await SELF.fetch(`${ORIGIN}/favicon.svg`);
		expectPublicAssetHeaders(get);
		expect(get.headers.get("content-type")).toMatch(/^image\/svg\+xml\b/);
		expect(get.headers.get("content-security-policy")).toBe(SVG_CSP);
		const svgBytes = new Uint8Array(await get.arrayBuffer());
		const svg = new TextDecoder().decode(svgBytes);
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg).toContain('aria-label="Vaultwire"');
		expect(get.headers.get("content-length")).toBe(String(svgBytes.byteLength));

		const head = await SELF.fetch(`${ORIGIN}/favicon.svg`, { method: "HEAD" });
		expectPublicAssetHeaders(head);
		expect(head.headers.get("content-security-policy")).toBe(SVG_CSP);
		expect(head.headers.get("content-length")).toBe(
			String(svgBytes.byteLength),
		);
		expect(await head.text()).toBe("");
	});

	it("serves the ICO icon without authentication for GET and headers only for HEAD", async () => {
		const get = await SELF.fetch(`${ORIGIN}/favicon.ico`);
		expectPublicAssetHeaders(get);
		expect(get.headers.get("content-type")).toBe("image/x-icon");
		const bytes = new Uint8Array(await get.arrayBuffer());
		expect(get.headers.get("content-length")).toBe(String(bytes.byteLength));
		expect([...bytes]).toEqual([...new Uint8Array(bundledIco)]);
		const frames = icoFrames(bytes);
		expect(frames.map(({ width, height }) => [width, height])).toEqual([
			[16, 16],
			[32, 32],
			[48, 48],
		]);
		for (const frame of frames) {
			expect([...frame.png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
			expect(pngDimensions(frame.png)).toEqual({
				width: frame.width,
				height: frame.height,
			});
		}

		const head = await SELF.fetch(`${ORIGIN}/favicon.ico`, { method: "HEAD" });
		expectPublicAssetHeaders(head);
		expect(head.headers.get("content-type")).toBe("image/x-icon");
		expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
		expect(await head.text()).toBe("");
	});

	it("ignores the query string and keeps an exact path match", async () => {
		const response = await SELF.fetch(`${ORIGIN}/favicon.png?v=1`);
		expectPublicAssetHeaders(response);
		expect(response.headers.get("content-type")).toBe("image/png");
		await response.body?.cancel();
		const ico = await SELF.fetch(`${ORIGIN}/favicon.ico?v=1`);
		expectPublicAssetHeaders(ico);
		expect(ico.headers.get("content-type")).toBe("image/x-icon");
		await ico.body?.cancel();
	});

	it.each(["POST", "PUT", "DELETE", "PATCH"])(
		"does not serve an asset for %s",
		async (method) => {
			for (const path of ["/favicon.png", "/favicon.svg", "/favicon.ico"]) {
				const response = await SELF.fetch(`${ORIGIN}${path}`, { method });
				expect(response.status).toBe(404);
				expect(response.headers.get("content-type")).toBe(
					"text/plain; charset=UTF-8",
				);
				await response.body?.cancel();
			}
		},
	);

	it.each([
		"/favicon.ICO",
		"/favicon.ico/",
		"/favicon.png/",
		"/favicon",
		"/FAVICON.PNG",
		"/favicon.svg/",
		"/assets/favicon.png",
	])("does not serve %s as a public asset", async (path) => {
		const response = await SELF.fetch(`${ORIGIN}${path}`);
		expect(response.status).toBe(404);
		expect(response.headers.get("content-type")).toBe(
			"text/plain; charset=UTF-8",
		);
		await response.body?.cancel();
	});

	it("returns 404 for a request whose origin differs from the service origin", async () => {
		for (const path of ["/favicon.png", "/favicon.svg", "/favicon.ico"]) {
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
	it("advertises title, description, website, and versioned icons at 2025-11-25", async () => {
		const result = await initialize("2025-11-25");
		expect(result.protocolVersion).toBe("2025-11-25");
		expect(result.serverInfo).toEqual({
			name: "vaultwire",
			version: "1.0.0",
			title: "Vaultwire",
			description: DESCRIPTION,
			websiteUrl: ORIGIN,
			icons: [
				{
					src: `${ORIGIN}/favicon.png?v=1`,
					mimeType: "image/png",
					sizes: ["512x512"],
				},
				{
					src: `${ORIGIN}/favicon.svg?v=1`,
					mimeType: "image/svg+xml",
					sizes: ["any"],
				},
			],
		});
	});

	// "2024-01-01" sorts below every gate, so a raw passthrough of the requested
	// version would drop all branding there while the SDK still answers 2025-11-25.
	it.each(["2099-01-01", "2024-01-01"])(
		"sends full branding when unsupported version %s negotiates 2025-11-25",
		async (requested) => {
			const result = await initialize(requested);
			expect(result.protocolVersion).toBe("2025-11-25");
			expect(result.serverInfo).toHaveProperty("title", "Vaultwire");
			expect(result.serverInfo).toHaveProperty("description");
			expect(result.serverInfo).toHaveProperty("icons");
			expect(result.serverInfo).toHaveProperty("websiteUrl", ORIGIN);
		},
	);

	it("completes a 2025-06-18 handshake with the name, version, and title only", async () => {
		const result = await initialize("2025-06-18");
		expect(result.protocolVersion).toBe("2025-06-18");
		expect(result.serverInfo).toEqual({
			name: "vaultwire",
			version: "1.0.0",
			title: "Vaultwire",
		});
	});

	it("completes a 2025-03-26 handshake with the name and version only", async () => {
		const result = await initialize("2025-03-26");
		expect(result.protocolVersion).toBe("2025-03-26");
		expect(result.serverInfo).toEqual({ name: "vaultwire", version: "1.0.0" });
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
