import { logMcpInitialize, mcpInitializeEvent } from "@worker/transport/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("MCP initialize log event", () => {
	it("keeps only the event, protocol versions, and client name and version", () => {
		expect(
			mcpInitializeEvent(
				{
					protocolVersion: "2025-06-18",
					capabilities: { roots: {} },
					clientInfo: {
						name: "openai-mcp",
						version: "1.0.0",
						title: "ChatGPT",
						websiteUrl: "https://example.test",
					},
					_meta: { token: "secret" },
				},
				"2025-06-18",
			),
		).toEqual({
			event: "mcp_initialize",
			protocol_version: "2025-06-18",
			requested_protocol_version: "2025-06-18",
			client_name: "openai-mcp",
			client_version: "1.0.0",
		});
	});

	it("strips control, format, and line separator characters and trims", () => {
		const event = mcpInitializeEvent(
			{
				protocolVersion: "2025-11-25\n",
				clientInfo: {
					name: " claude\u0000-\u001b[31mai\u202e\u200d ",
					version: "\t0.1\r\n\u2028",
				},
			},
			"2025-11-25",
		);
		expect(event.client_name).toBe("claude-[31mai");
		expect(event.client_version).toBe("0.1");
		expect(event.requested_protocol_version).toBe("2025-11-25");
	});

	it("caps each client string at 80 code points without splitting a surrogate pair", () => {
		const event = mcpInitializeEvent(
			{
				protocolVersion: "x".repeat(200),
				clientInfo: { name: "😀".repeat(100), version: "v".repeat(81) },
			},
			"2025-11-25",
		);
		expect(Array.from(event.client_name ?? "")).toHaveLength(80);
		expect(event.client_name).toBe("😀".repeat(80));
		expect(event.client_version).toBe("v".repeat(80));
		expect(event.requested_protocol_version).toBe("x".repeat(80));
	});

	it.each([
		["missing params", undefined],
		["non-object params", "initialize"],
		["missing client info", { protocolVersion: 20250618 }],
		["non-object client info", { clientInfo: "client" }],
		["non-string fields", { clientInfo: { name: 7, version: { v: 1 } } }],
		[
			"only removed characters",
			{ clientInfo: { name: "\u0000\u200b ", version: "" } },
		],
	])("reports null for %s", (_label, params) => {
		expect(mcpInitializeEvent(params, "2025-11-25")).toEqual({
			event: "mcp_initialize",
			protocol_version: "2025-11-25",
			requested_protocol_version: null,
			client_name: null,
			client_version: null,
		});
	});

	it("writes one JSON line through console.info", () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		logMcpInitialize(
			{
				protocolVersion: "2025-03-26",
				clientInfo: { name: "a", version: "b" },
			},
			"2025-03-26",
		);
		expect(info).toHaveBeenCalledTimes(1);
		const [line, ...rest] = info.mock.calls[0] ?? [];
		expect(rest).toEqual([]);
		expect(JSON.parse(String(line))).toEqual({
			event: "mcp_initialize",
			protocol_version: "2025-03-26",
			requested_protocol_version: "2025-03-26",
			client_name: "a",
			client_version: "b",
		});
	});
});
