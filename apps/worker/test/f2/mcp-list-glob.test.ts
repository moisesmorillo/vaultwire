import { McpListNotesResultSchema } from "@vaultwire/protocol";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	localCallTool,
	mutationReceipt,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("list_notes glob", () => {
	it("filters full paths with segment and cross-segment wildcards and the prefix", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const root = `Glob/${crypto.randomUUID()}`;
		const paths = [
			`${root}/plan.md`,
			`${root}/a/task.md`,
			`${root}/a/b/deep.md`,
			`${root}/a/b/deep.canvas`,
			`${root}/Log/2026-12-05.md`,
		];
		for (const path of paths)
			await mutationReceipt(
				await callTool(token, "create_note", {
					path,
					epoch,
					content: path.endsWith(".canvas") ? "{}" : "x",
				}),
			);
		/** List the paths that one glob and optional prefix select. */
		const list = async (args: object) =>
			McpListNotesResultSchema.parse(
				(
					await toolResult(
						await callTool(token, "list_notes", {
							...args,
							include_url: false,
						}),
					)
				).structuredContent,
			)
				.entries.map((entry) => entry.path)
				.sort();
		expect(await list({ glob: `${root}/*.md` })).toEqual([`${root}/plan.md`]);
		expect(await list({ glob: `${root}/**/*.md` })).toEqual(
			[
				`${root}/plan.md`,
				`${root}/a/task.md`,
				`${root}/a/b/deep.md`,
				`${root}/Log/2026-12-05.md`,
			].sort(),
		);
		expect(await list({ glob: `${root}/Log/2026-1?-0?.md` })).toEqual([
			`${root}/Log/2026-12-05.md`,
		]);
		expect(await list({ prefix: `${root}/a/`, glob: "**/*.canvas" })).toEqual([
			`${root}/a/b/deep.canvas`,
		]);
		expect(await list({ glob: `${root.toLowerCase()}/*.MD` })).toEqual([]);
	});
});

describe("MCP write input log", () => {
	it("writes one mcp_write line with the argument size and no path or content", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const path = `Agents/write-log-${crypto.randomUUID()}.md`;
		const args = { path, epoch, content: "secret body" };
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		await mutationReceipt(await localCallTool(token, "create_note", args));
		const writes = info.mock.calls
			.map(([line]) => String(line))
			.filter((line) => line.includes("mcp_write"));
		expect(writes).toEqual([
			JSON.stringify({
				event: "mcp_write",
				tool: "create_note",
				input_bytes: new TextEncoder().encode(JSON.stringify(args)).byteLength,
			}),
		]);
		info.mockClear();
		await toolResult(
			await localCallTool(token, "read_note", { path, include_url: false }),
		);
		expect(
			info.mock.calls.some(([line]) => String(line).includes("mcp_write")),
		).toBe(false);
	});
});
