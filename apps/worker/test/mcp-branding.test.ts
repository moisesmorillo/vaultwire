import { mcpServerInfo } from "@worker/transport/mcp";
import { describe, expect, it } from "vitest";

/** Owner-approved description that every initialize response must carry. */
const DESCRIPTION =
	"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.";

describe("MCP server branding", () => {
	it("builds the website and icons only from the configured public origin", () => {
		const info = mcpServerInfo("https://vault.example");
		expect(info).toMatchObject({
			name: "vaultwire",
			title: "Vaultwire",
			websiteUrl: "https://vault.example",
			icons: [
				{
					src: "https://vault.example/favicon.png?v=1",
					mimeType: "image/png",
					sizes: ["512x512"],
				},
				{
					src: "https://vault.example/favicon.svg?v=1",
					mimeType: "image/svg+xml",
					sizes: ["any"],
				},
			],
		});
		expect(info.description).toBe(DESCRIPTION);
	});

	it("omits the website and icons without a public origin", () => {
		const info = mcpServerInfo(undefined);
		expect(info.name).toBe("vaultwire");
		expect(info.title).toBe("Vaultwire");
		expect(info.description).toBe(DESCRIPTION);
		expect(info).not.toHaveProperty("websiteUrl");
		expect(info).not.toHaveProperty("icons");
	});

	it("uses trimmed custom title and description from Worker configuration", () => {
		const info = mcpServerInfo("https://vault.example", {
			title: "  Team Vault  ",
			description: "\tA shared vault for agents.\n",
		});
		expect(info.name).toBe("vaultwire");
		expect(info.title).toBe("Team Vault");
		expect(info.description).toBe("A shared vault for agents.");
		expect(info.websiteUrl).toBe("https://vault.example");
	});

	it.each([
		["unset", undefined, undefined],
		["empty", "", ""],
		["whitespace-only", "   ", "\n\t "],
		["over-long", "T".repeat(101), "D".repeat(501)],
	])(
		"falls back to the defaults for %s values",
		(_case, title, description) => {
			const info = mcpServerInfo(undefined, { title, description });
			expect(info.name).toBe("vaultwire");
			expect(info.title).toBe("Vaultwire");
			expect(info.description).toBe(DESCRIPTION);
		},
	);

	it("accepts values at the length bounds", () => {
		const info = mcpServerInfo(undefined, {
			title: "T".repeat(100),
			description: "D".repeat(500),
		});
		expect(info.title).toBe("T".repeat(100));
		expect(info.description).toBe("D".repeat(500));
	});

	it("sends only fields that the negotiated protocol version defines", () => {
		const origin = "https://vault.example";
		expect(mcpServerInfo(origin, {}, "2025-03-26")).toEqual({
			name: "vaultwire",
			version: "1.0.0",
		});
		expect(mcpServerInfo(origin, {}, "2024-11-05")).toEqual({
			name: "vaultwire",
			version: "1.0.0",
		});
		expect(mcpServerInfo(origin, { title: "Team" }, "2025-06-18")).toEqual({
			name: "vaultwire",
			version: "1.0.0",
			title: "Team",
		});
		expect(mcpServerInfo(origin, {}, "2025-11-25")).toHaveProperty("icons");
		expect(mcpServerInfo(origin, {}, "2026-07-28")).toEqual(
			mcpServerInfo(origin, {}, "2025-11-25"),
		);
	});
});
