import {
	fromJsonSchema,
	type JsonSchemaType,
} from "@modelcontextprotocol/server";
import {
	McpHistoryResultSchema,
	McpMutationOutputSchema,
	McpPartialEditOutputSchema,
	McpReadNotesResultSchema,
	McpReadSectionResultSchema,
	McpSearchNotesResultSchema,
} from "@vaultwire/protocol";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { describe, expect, it } from "vitest";

/** One tool entry of a `tools/list` reply, with the two published JSON Schemas. */
type ListedTool = {
	name: string;
	inputSchema: JsonSchemaType;
	outputSchema?: JsonSchemaType;
};

/** Fetch the live `tools/list` reply through production OAuth and MCP dispatch. */
async function listTools(token: string): Promise<ListedTool[]> {
	const listed = (await (
		await postMcp(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })
	).json()) as { result?: { tools?: ListedTool[] } };
	return listed.result?.tools ?? [];
}

/**
 * Walk a JSON Schema document and return the JSON pointer of every node that closes an object
 * with `additionalProperties: false`, at any depth.
 */
function closedObjectPaths(node: unknown, pointer = ""): string[] {
	if (Array.isArray(node))
		return node.flatMap((child, index) =>
			closedObjectPaths(child, `${pointer}/${index}`),
		);
	if (typeof node !== "object" || node === null) return [];
	const own =
		"additionalProperties" in node && node.additionalProperties === false
			? [pointer || "/"]
			: [];
	return [
		...own,
		...Object.entries(node).flatMap(([key, child]) =>
			closedObjectPaths(child, `${pointer}/${key}`),
		),
	];
}

/**
 * Run the output check that an MCP client runs on a tool result: the SDK Standard Schema
 * adapter over the published JSON Schema, with the SDK default validator.
 * Returns the issues, or an empty list when the value is valid.
 */
async function clientIssues(
	schema: JsonSchemaType | undefined,
	value: unknown,
) {
	if (schema === undefined) throw new Error("The tool has no output schema");
	const result = await fromJsonSchema(schema)["~standard"].validate(value);
	return result.issues ?? [];
}

/** Return the published output schema of one listed tool. */
function outputSchemaOf(tools: ListedTool[], name: string) {
	return tools.find((tool) => tool.name === name)?.outputSchema;
}

describe("additive MCP output fields (cached tool lists)", () => {
	it("publishes open output schemas and strict input schemas", async () => {
		const { token } = await issueToken();
		const tools = await listTools(token);
		const withOutput = tools.filter((tool) => tool.outputSchema !== undefined);
		expect(withOutput.length).toBeGreaterThan(20);
		for (const tool of withOutput)
			expect(closedObjectPaths(tool.outputSchema), tool.name).toEqual([]);
		for (const tool of tools)
			expect(tool.inputSchema, tool.name).toMatchObject({
				type: "object",
				additionalProperties: false,
			});
	});

	it("accepts real results with extra top-level and nested fields under the published schemas", async () => {
		const { token } = await issueToken();
		const tools = await listTools(token);
		const epoch = await currentEpoch(token);
		const marker = `compatmarker${crypto.randomUUID().replaceAll("-", "")}`;
		const path = `Agents/output-compat-${crypto.randomUUID()}.md`;

		const created = await toolResult(
			await callTool(token, "create_note", {
				path,
				epoch,
				content: `# Log\n${marker}\n`,
			}),
		);
		const receipt = McpMutationOutputSchema.parse(created.structuredContent);
		expect(
			await clientIssues(outputSchemaOf(tools, "create_note"), {
				...receipt,
				future_field: "added later",
			}),
		).toEqual([]);

		const appended = await toolResult(
			await callTool(token, "append_under_heading", {
				path,
				etag: receipt.etag,
				heading: "Log",
				text: "appended line",
				idempotency_key: `compat-append-${crypto.randomUUID()}`,
			}),
		);
		const edit = McpPartialEditOutputSchema.parse(appended.structuredContent);
		const [change] = edit.changes ?? [];
		const [region] = change?.regions ?? [];
		if (change === undefined || region === undefined)
			throw new Error("append_under_heading returned no change region");
		expect(
			await clientIssues(outputSchemaOf(tools, "append_under_heading"), {
				...edit,
				future_field: 1,
				changes: [
					{
						...change,
						future_field: true,
						regions: [{ ...region, future_field: "x" }],
					},
				],
			}),
		).toEqual([]);

		const read = await toolResult(
			await callTool(token, "read_notes", { items: [{ path }] }),
		);
		const notes = McpReadNotesResultSchema.parse(read.structuredContent);
		expect(
			await clientIssues(outputSchemaOf(tools, "read_notes"), {
				...notes,
				future_field: 1,
				items: notes.items.map((item) => ({ ...item, future_field: 1 })),
			}),
		).toEqual([]);

		const searched = await toolResult(
			await callTool(token, "search_notes", { query: marker }),
		);
		const search = McpSearchNotesResultSchema.parse(searched.structuredContent);
		expect(search.results.map((hit) => hit.path)).toContain(path);
		expect(
			await clientIssues(outputSchemaOf(tools, "search_notes"), {
				...search,
				future_field: 1,
				results: search.results.map((hit) => ({ ...hit, future_field: 1 })),
			}),
		).toEqual([]);
	});

	it("parses real get_history and read_section results strictly and accepts extra fields under the published schemas", async () => {
		const { token } = await issueToken();
		const tools = await listTools(token);
		const epoch = await currentEpoch(token);
		const path = `Agents/output-compat-${crypto.randomUUID()}.md`;
		McpMutationOutputSchema.parse(
			(
				await toolResult(
					await callTool(token, "create_note", {
						path,
						epoch,
						content: "# Log\nfirst line\n",
					}),
				)
			).structuredContent,
		);

		const history = McpHistoryResultSchema.parse(
			(await toolResult(await callTool(token, "get_history", { path })))
				.structuredContent,
		);
		expect(history.entries.length).toBeGreaterThan(0);
		expect(
			await clientIssues(outputSchemaOf(tools, "get_history"), {
				...history,
				future_field: 1,
				entries: history.entries.map((entry) => ({
					...entry,
					future_field: 1,
				})),
			}),
		).toEqual([]);

		const section = McpReadSectionResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "read_section", { path, heading: "Log" }),
				)
			).structuredContent,
		);
		expect(section.content).toContain("first line");
		expect(
			await clientIssues(outputSchemaOf(tools, "read_section"), {
				...section,
				future_field: 1,
				range: { ...section.range, future_field: 1 },
			}),
		).toEqual([]);
	});

	it("still lets the published schemas reject a result that breaks a known field", async () => {
		const { token } = await issueToken();
		const tools = await listTools(token);
		expect(
			(
				await clientIssues(outputSchemaOf(tools, "create_note"), {
					epoch: 1,
					etag: "not an etag",
				})
			).length,
		).toBeGreaterThan(0);
	});
});
