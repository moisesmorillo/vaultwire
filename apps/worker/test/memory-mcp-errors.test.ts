import type { MemoryAuthorizationContext } from "@vaultwire/protocol";
import type { MemoryVaultGateway } from "@worker/application/memory";
import type { Env } from "@worker/env";
import { createMemoryWorker } from "@worker/transport/memory";
import { describe, expect, it } from "vitest";

/** Text that a failing gateway puts in its error. No reply may carry it. */
const MARKER = "secret-marker-0b7d";

/** Verified recall-only identity of the test. */
const RECALLER: MemoryAuthorizationContext = {
	client_id: "client-r",
	grant_id: "grant-r",
	scopes: ["memory:recall"],
};

/** Gateway whose MCP recall throws an error with {@link MARKER}. */
const THROWING: MemoryVaultGateway = {
	memoryHandshake: async () => {
		throw new Error("not used");
	},
	memoryGrantRevoked: async () => false,
	memoryCaptureEnabled: async () => false,
	memoryImportCount: async () => {
		throw new Error("Unexpected count");
	},
	memoryImportStage: async () => {
		throw new Error("Unexpected import");
	},
	memoryCapture: async () => {
		throw new Error("not used");
	},
	memoryRecall: async () => {
		throw new Error("not used");
	},
	memoryRecallForMcp: async () => {
		throw new Error(`storage failed: ${MARKER}`);
	},
};

describe("memory MCP tool errors", () => {
	it("returns a fixed internal_error tool result without the error message", async () => {
		const app = createMemoryWorker(
			async () => RECALLER,
			() => THROWING,
		);
		const response = await app.fetch(
			new Request("https://service.test/memory/mcp", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"mcp-protocol-version": "2025-06-18",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "memory_recall", arguments: { query: "TS2345" } },
				}),
			}),
			{} as Env,
		);
		const text = await response.text();
		expect(text).not.toContain(MARKER);
		const body = JSON.parse(text) as {
			result: { isError: boolean; content: { text: string }[] };
		};
		expect(body.result.isError).toBe(true);
		expect(body.result.content[0]?.text).toBe(
			"internal_error: The memory recall failed.",
		);
	});
});
