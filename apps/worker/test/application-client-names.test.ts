import { DEVICE_CALLBACK_URI } from "@vaultwire/protocol";
import {
	deriveClientName,
	parseClientPlatform,
	sanitizeClientName,
} from "@worker/application/client-names";
import { describe, expect, it } from "vitest";

/** Loopback redirect that a local MCP client registers. */
const LOOPBACK = "http://127.0.0.1:33418/callback";
/** Client hint value that a Chromium browser on macOS sends. */
const MAC_HINT = { secChUaPlatform: '"macOS"', userAgent: null };
/** Consent browser that sends no usable platform signal. */
const NO_HINT = { secChUaPlatform: null, userAgent: null };

describe("deriveClientName web brands", () => {
	it.each([
		[["https://claude.ai/api/mcp/auth_callback"], "Claude"],
		[["https://claude.com/api/mcp/auth_callback"], "Claude"],
		[
			[
				"https://claude.ai/api/mcp/auth_callback",
				"https://claude.com/api/mcp/auth_callback",
			],
			"Claude",
		],
		[["https://chatgpt.com/connector_platform_oauth_redirect"], "ChatGPT"],
		[["https://chatgpt.com/connector/oauth/abc123"], "ChatGPT"],
		[
			["https://global.consent.azure-apim.net/redirect/some-connector"],
			"Microsoft Copilot Studio",
		],
	])("maps %j to %s without a platform suffix", (redirectUris, expected) => {
		expect(
			deriveClientName({
				redirectUris,
				clientName: "anything",
				platform: MAC_HINT,
			}),
		).toBe(expected);
	});

	it("needs the exact path, not only the host", () => {
		expect(
			deriveClientName({
				redirectUris: ["https://claude.ai/other/callback"],
				clientName: "Some web app",
				platform: MAC_HINT,
			}),
		).toBe("Some web app");
	});

	it("rejects a web brand host on another port or scheme", () => {
		expect(
			deriveClientName({
				redirectUris: ["https://claude.ai:8443/api/mcp/auth_callback"],
				clientName: "Port app",
				platform: NO_HINT,
			}),
		).toBe("Port app");
	});

	it("treats a mixed web and loopback registration as local", () => {
		expect(
			deriveClientName({
				redirectUris: [
					"https://vscode.dev/redirect",
					"http://127.0.0.1:33418/",
				],
				clientName: "Visual Studio Code",
				platform: MAC_HINT,
			}),
		).toBe("VS Code · macOS");
		expect(
			deriveClientName({
				redirectUris: [
					"https://claude.ai/api/mcp/auth_callback",
					"cursor://anysphere.cursor-mcp/oauth/callback",
				],
				clientName: "Cursor",
				platform: MAC_HINT,
			}),
		).toBe("Cursor · macOS");
	});

	it("never grants a web brand from client_name alone", () => {
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "Claude",
				platform: NO_HINT,
			}),
		).not.toBe("Claude");
		expect(
			deriveClientName({
				redirectUris: ["https://evil.test/callback"],
				clientName: "ChatGPT",
				platform: NO_HINT,
			}),
		).not.toBe("ChatGPT");
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "claude",
				platform: MAC_HINT,
			}),
		).toBe("OAuth client · macOS");
	});
});

describe("deriveClientName local brands", () => {
	it.each([
		["Claude Code", "Claude Code"],
		["claude code (vaultwire)", "Claude Code"],
		["Claude Desktop", "Claude Desktop"],
		["Codex", "Codex"],
		["Cursor", "Cursor"],
		["Cursor (my server)", "Cursor"],
		["Visual Studio Code", "VS Code"],
		["Visual Studio Code - Insiders", "VS Code"],
		["Code - OSS", "VS Code"],
		["Gemini CLI MCP Client", "Gemini CLI"],
		["Zed", "Zed"],
		["Goose", "goose"],
		["MCP Inspector", "MCP Inspector"],
		["Cline", "Cline"],
		["Continue", "Continue"],
		["Continue Dev, Inc", "Continue"],
		["opencode", "opencode"],
		["Windsurf Editor", "Windsurf"],
		["  CLAUDE \t  CODE  ", "Claude Code"],
	])("maps local client_name %j to %s", (clientName, brand) => {
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName,
				platform: MAC_HINT,
			}),
		).toBe(`${brand} · macOS`);
	});

	it("recognizes Cursor by its custom-scheme redirect", () => {
		expect(
			deriveClientName({
				redirectUris: ["cursor://anysphere.cursor-mcp/oauth/callback"],
				clientName: "my server",
				platform: MAC_HINT,
			}),
		).toBe("Cursor · macOS");
	});

	it("treats localhost, IPv6 loopback, and custom schemes as local", () => {
		for (const redirect of [
			"http://localhost:8080/cb",
			"http://[::1]:9000/cb",
			"com.example.app:/oauth",
		])
			expect(
				deriveClientName({
					redirectUris: [redirect],
					clientName: "Codex",
					platform: MAC_HINT,
				}),
			).toBe("Codex · macOS");
	});

	it("keeps an unknown or generic local name with the platform suffix", () => {
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "My Agent",
				platform: MAC_HINT,
			}),
		).toBe("My Agent · macOS");
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "MCP CLI Client",
				platform: MAC_HINT,
			}),
		).toBe("MCP CLI Client · macOS");
	});

	it("leaves out the suffix when the platform is unknown", () => {
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "Claude Code",
				platform: NO_HINT,
			}),
		).toBe("Claude Code");
	});
});

describe("deriveClientName fallbacks", () => {
	it("keeps an unknown web client's sanitized name without a suffix", () => {
		expect(
			deriveClientName({
				redirectUris: ["https://app.example.test/callback"],
				clientName: " Example\u0007  App ",
				platform: MAC_HINT,
			}),
		).toBe("Example App");
	});

	it.each([[undefined], [""], ["   \u0000\u001f  "]])(
		"uses OAuth client when client_name is %j",
		(clientName) => {
			expect(
				deriveClientName({
					redirectUris: ["https://app.example.test/callback"],
					clientName,
					platform: NO_HINT,
				}),
			).toBe("OAuth client");
		},
	);

	it("names the Vaultwire plugin by its device name without a suffix", () => {
		expect(
			deriveClientName({
				redirectUris: [DEVICE_CALLBACK_URI],
				clientName: "Mac",
				platform: MAC_HINT,
			}),
		).toBe("Obsidian · Mac");
		expect(
			deriveClientName({
				redirectUris: [DEVICE_CALLBACK_URI],
				clientName: undefined,
				platform: MAC_HINT,
			}),
		).toBe("Obsidian");
	});

	it("bounds a composed name to 80 UTF-16 code units", () => {
		const long = "x".repeat(200);
		const local = deriveClientName({
			redirectUris: [LOOPBACK],
			clientName: long,
			platform: MAC_HINT,
		});
		expect(local.length).toBeLessThanOrEqual(80);
		expect(local.endsWith(" · macOS")).toBe(true);
		const plugin = deriveClientName({
			redirectUris: [DEVICE_CALLBACK_URI],
			clientName: long,
			platform: NO_HINT,
		});
		expect(plugin.length).toBeLessThanOrEqual(80);
		expect(plugin.startsWith("Obsidian · ")).toBe(true);
	});
});

describe("sanitizeClientName", () => {
	it("removes control characters, collapses whitespace, trims, and bounds length", () => {
		expect(sanitizeClientName("\u0000 a\n\tb\u007f  c ")).toBe("a b c");
		expect(sanitizeClientName("y".repeat(81))).toHaveLength(80);
		expect(sanitizeClientName(undefined)).toBe("");
	});

	it("does not cut a surrogate pair at the bound", () => {
		const value = `${"a".repeat(79)}😀`;
		expect(sanitizeClientName(value)).toBe("a".repeat(79));
	});
});

describe("parseClientPlatform", () => {
	it.each([
		['"macOS"', "macOS"],
		['"Windows"', "Windows"],
		['"Linux"', "Linux"],
		['"Android"', "Android"],
		['"Chrome OS"', "ChromeOS"],
		['"ChromeOS"', "ChromeOS"],
		['"iOS"', "iOS"],
	])("reads Sec-CH-UA-Platform %s", (hint, expected) => {
		expect(
			parseClientPlatform({ secChUaPlatform: hint, userAgent: null }),
		).toBe(expected);
	});

	it.each([
		[
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
			"macOS",
		],
		[
			"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
			"iOS",
		],
		[
			"Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
			"iPadOS",
		],
		[
			"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
			"Android",
		],
		[
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
			"Windows",
		],
		[
			"Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
			"Linux",
		],
		[
			"Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
			"ChromeOS",
		],
	])("reads the User-Agent %s", (userAgent, expected) => {
		expect(parseClientPlatform({ secChUaPlatform: null, userAgent })).toBe(
			expected,
		);
	});

	it("falls back to the User-Agent when the hint is unknown", () => {
		expect(
			parseClientPlatform({
				secChUaPlatform: '"Unknown"',
				userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
			}),
		).toBe("Windows");
	});

	it("returns null for an unknown platform", () => {
		expect(
			parseClientPlatform({
				secChUaPlatform: '"Unknown"',
				userAgent: "curl/8.0",
			}),
		).toBeNull();
		expect(parseClientPlatform(NO_HINT)).toBeNull();
	});
});
