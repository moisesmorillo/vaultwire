import { McpSearchNotesResultSchema } from "@vaultwire/protocol";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	mutationReceipt,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, it } from "vitest";

/** Search through the production MCP path and parse the canonical result. */
async function searchNotes(token: string, args: object) {
	const result = await toolResult(await callTool(token, "search_notes", args));
	expect(result.isError).not.toBe(true);
	return McpSearchNotesResultSchema.parse(result.structuredContent);
}

describe("search_notes filters", () => {
	it("finds the issue number as a word inside one folder without UUID matches", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const folder = `Projects/${crypto.randomUUID()}/`;
		const notes: [string, string][] = [
			[`${folder}issue.md`, "# Board\n## Open\nTicket 103 needs review.\n"],
			[
				`${folder}uuid.md`,
				"---\nid: 1f2e3d4c-0103-4b5a-9c8d-7e6f5a4b3c2d\n---\nref 51034\n",
			],
			[`${folder}meta.md`, "---\nticket: 103\n---\n# Notes\nnone\n"],
			[`Elsewhere/${crypto.randomUUID()}.md`, "Ticket 103 elsewhere.\n"],
		];
		for (const [path, content] of notes)
			await mutationReceipt(
				await callTool(token, "create_note", { path, epoch, content }),
			);
		const words = await searchNotes(token, {
			query: "103",
			prefix: folder,
			whole_word: true,
			include_heading: true,
			include_url: false,
		});
		expect(words.scan_limited).toBe(false);
		expect(
			words.results
				.map(({ path, heading }) => ({ path, heading }))
				.sort((left, right) => left.path.localeCompare(right.path)),
		).toEqual([
			{ path: `${folder}issue.md`, heading: "Open" },
			{ path: `${folder}meta.md`, heading: null },
		]);
		const body = await searchNotes(token, {
			query: "103",
			prefix: [folder],
			whole_word: true,
			scope: "body",
			include_url: false,
		});
		expect(body.results.map((hit) => hit.path)).toEqual([`${folder}issue.md`]);
		expect(body.results[0]?.snippet).toContain("Ticket 103 needs review.");
		const plain = await searchNotes(token, {
			query: "103",
			include_url: false,
			limit: 50,
		});
		expect(plain).not.toHaveProperty("scan_limited");
		expect(plain.results.map((hit) => hit.path)).toEqual(
			expect.arrayContaining([`${folder}uuid.md`, `${folder}issue.md`]),
		);
	});
});
