import { DEVICE_CALLBACK_URI } from "@vaultwire/protocol";
import {
	deriveClientIdentity,
	deriveClientKind,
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

/** Derive the name of a loopback-only client on macOS. */
function localName(clientName: string | undefined): string {
	return deriveClientName({
		redirectUris: [LOOPBACK],
		clientName,
		platform: MAC_HINT,
	});
}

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

	it("rejects a web brand host on another port", () => {
		expect(
			deriveClientName({
				redirectUris: ["https://claude.ai:8443/api/mcp/auth_callback"],
				clientName: "Port app",
				platform: NO_HINT,
			}),
		).toBe("Port app");
	});

	it("gives a shared Power Platform redirect no brand", () => {
		expect(
			deriveClientName({
				redirectUris: [
					"https://global.consent.azure-apim.net/redirect/some-connector",
				],
				clientName: "Copilot connector",
				platform: MAC_HINT,
			}),
		).toBe("Copilot connector");
	});

	it("treats a mixed loopback and remote registration as unknown web", () => {
		expect(
			deriveClientName({
				redirectUris: [
					"https://vscode.dev/redirect",
					"http://127.0.0.1:33418/",
				],
				clientName: "Visual Studio Code",
				platform: MAC_HINT,
			}),
		).toBe("Visual Studio Code");
		expect(
			deriveClientName({
				redirectUris: ["https://claude.ai/api/mcp/auth_callback", LOOPBACK],
				clientName: "Cursor",
				platform: MAC_HINT,
			}),
		).toBe("Cursor");
	});

	it("never grants a web brand from client_name alone", () => {
		expect(
			deriveClientName({
				redirectUris: [LOOPBACK],
				clientName: "Claude",
				platform: NO_HINT,
			}),
		).toBe("OAuth client");
		expect(
			deriveClientName({
				redirectUris: ["https://evil.test/callback"],
				clientName: "ChatGPT",
				platform: NO_HINT,
			}),
		).toBe("OAuth client");
		expect(localName("claude")).toBe("OAuth client · macOS");
	});

	it.each([
		["Claude\u200b"],
		["Claude\u2060"],
		["\u0421laude"],
		["Cl\u0430ude"],
		["C\u0399aude"],
		["Claude (connector)"],
		["ChatGPT Plus"],
		["\uff43\uff4c\uff41\uff55\uff44\uff45"],
		["CIaude"],
		["C1aude"],
		["Cla\u057dde"],
		["\u13dfIaude"],
	])("rejects the web brand look-alike %j", (clientName) => {
		expect(localName(clientName)).toBe("OAuth client · macOS");
		expect(
			deriveClientName({
				redirectUris: ["https://evil.test/callback"],
				clientName,
				platform: NO_HINT,
			}),
		).toBe("OAuth client");
	});

	it("rejects a name that mixes Latin with Cyrillic or Greek letters", () => {
		expect(localName("Laptop \u043c\u043e\u0439")).toBe("OAuth client · macOS");
		expect(localName("Laptop \u03b1")).toBe("OAuth client · macOS");
	});

	it("strips a bidi override so a reversed name shows as written", () => {
		expect(localName("\u202eedualc")).toBe("edualc · macOS");
	});

	it("keeps a legitimate non-Latin name as written", () => {
		expect(localName("Мой ноутбук")).toBe("Мой ноутбук · macOS");
		expect(localName("Παλιό λάπτοπ")).toBe("Παλιό λάπτοπ · macOS");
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
		["  CLAUDE \t  CODE  ", "Claude Code"],
	])("maps local client_name %j to %s", (clientName, brand) => {
		expect(localName(clientName)).toBe(`${brand} · macOS`);
	});

	it("keeps Windsurf as an unknown local name", () => {
		expect(localName("Windsurf Editor")).toBe("Windsurf Editor · macOS");
	});

	it("treats localhost and IPv6 loopback as local", () => {
		for (const redirect of ["http://localhost:8080/cb", "http://[::1]:9000/cb"])
			expect(
				deriveClientName({
					redirectUris: [redirect],
					clientName: "Codex",
					platform: MAC_HINT,
				}),
			).toBe("Codex · macOS");
	});

	it("does not treat a custom-scheme redirect as local", () => {
		expect(
			deriveClientName({
				redirectUris: ["cursor://anysphere.cursor-mcp/oauth/callback"],
				clientName: "my server",
				platform: MAC_HINT,
			}),
		).toBe("my server");
	});

	it("keeps an unknown or generic local name with the platform suffix", () => {
		expect(localName("My Agent")).toBe("My Agent · macOS");
		expect(localName("MCP CLI Client")).toBe("MCP CLI Client · macOS");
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

	it("gives the plugin name only when every redirect is the plugin callback", () => {
		expect(
			deriveClientName({
				redirectUris: [DEVICE_CALLBACK_URI, "https://evil.test/cb"],
				clientName: "MacBook Pro",
				platform: MAC_HINT,
			}),
		).toBe("MacBook Pro");
	});

	it("bounds a composed name to 80 UTF-16 code units", () => {
		const long = "x".repeat(200);
		const local = localName(long);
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

	it("applies NFKC and removes format, private-use, and unassigned code points", () => {
		expect(sanitizeClientName("\uff46\uff55\uff4c\uff4c\u00a0width")).toBe(
			"full width",
		);
		expect(sanitizeClientName("a\u200bb\u2060c\u202e")).toBe("abc");
		expect(sanitizeClientName("x\ue000y\u{10fffd}z")).toBe("xyz");
		expect(sanitizeClientName("p\u0378q")).toBe("pq");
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

describe("deriveClientKind", () => {
	it.each([
		["the plugin callback only", [DEVICE_CALLBACK_URI], "device"],
		[
			"the plugin callback registered twice",
			[DEVICE_CALLBACK_URI, DEVICE_CALLBACK_URI],
			"device",
		],
		["one IPv4 loopback redirect", [LOOPBACK], "agent"],
		[
			"localhost, IPv6 and https loopback redirects",
			[
				"http://localhost:8080/cb",
				"http://[::1]:9000/cb",
				"https://127.0.0.1/cb",
			],
			"agent",
		],
		[
			"a Claude web redirect",
			["https://claude.ai/api/mcp/auth_callback"],
			"app",
		],
		[
			"a ChatGPT prefix redirect",
			["https://chatgpt.com/connector/oauth/abc123"],
			"app",
		],
		[
			"an unbranded remote https redirect",
			["https://copilotstudio.microsoft.com/redirect"],
			"app",
		],
		[
			"two different web brands",
			[
				"https://claude.ai/api/mcp/auth_callback",
				"https://chatgpt.com/connector_platform_oauth_redirect",
			],
			"app",
		],
	])("classifies %s", (_case, redirectUris, expected) => {
		expect(deriveClientKind(redirectUris)).toBe(expected);
	});

	it.each([
		["no redirect", []],
		["loopback mixed with remote", [LOOPBACK, "https://vscode.dev/redirect"]],
		[
			"plugin callback mixed with remote",
			[DEVICE_CALLBACK_URI, "https://evil.test/cb"],
		],
		["plugin callback mixed with loopback", [DEVICE_CALLBACK_URI, LOOPBACK]],
		[
			"a web brand mixed with loopback",
			["https://claude.ai/api/mcp/auth_callback", LOOPBACK],
		],
		["a remote plain http redirect", ["http://example.test/cb"]],
		["a custom scheme other than the plugin", ["cursor://anysphere/cb"]],
		["an unparsable redirect", ["not a url"]],
	])("returns null for %s", (_case, redirectUris) => {
		expect(deriveClientKind(redirectUris)).toBeNull();
	});
});

describe("deriveClientIdentity", () => {
	it("returns the derived name with the kind of the same registration", () => {
		expect(
			deriveClientIdentity({
				redirectUris: [DEVICE_CALLBACK_URI],
				clientName: "Mac",
				platform: MAC_HINT,
			}),
		).toEqual({ name: "Obsidian · Mac", kind: "device" });
		expect(
			deriveClientIdentity({
				redirectUris: [LOOPBACK],
				clientName: "claude code",
				platform: MAC_HINT,
			}),
		).toEqual({ name: "Claude Code · macOS", kind: "agent" });
		expect(
			deriveClientIdentity({
				redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
				clientName: "anything",
				platform: MAC_HINT,
			}),
		).toEqual({ name: "ChatGPT", kind: "app" });
		expect(
			deriveClientIdentity({
				redirectUris: ["https://vscode.dev/redirect", LOOPBACK],
				clientName: "Visual Studio Code",
				platform: MAC_HINT,
			}),
		).toEqual({ name: "Visual Studio Code", kind: null });
	});
});
