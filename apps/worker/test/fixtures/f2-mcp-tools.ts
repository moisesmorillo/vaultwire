import { env, runInDurableObject } from "cloudflare:test";
import {
	isCallToolResult,
	isJSONRPCResultResponse,
} from "@modelcontextprotocol/server";
import {
	McpListNotesResultSchema,
	McpMutationOutputSchema,
	McpPartialEditOutputSchema,
	McpReadNoteResultSchema,
	McpToolErrorSchema,
} from "@vaultwire/protocol";
import productionWorker from "@worker/index";
import { postMcp } from "@worker/test-fixtures/f2-mcp";
import { expect } from "vitest";

/** Send one tool call through production OAuth, MCP dispatch, and the real Durable Object. */
export function callTool(token: string, name: string, args: object) {
	return postMcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
}

/**
 * Send one tool call through the production Worker in this isolate.
 * Same-isolate spies can then pause native work, as the existing seam tests do.
 * The request declares its `content-length`, so a paused call reserves only its own envelope
 * bytes and a concurrent call still gets admission.
 */
export function localCallTool(token: string, name: string, args: object) {
	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	return productionWorker.fetch(
		new Request("https://service.test/mcp", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				"content-length": String(new TextEncoder().encode(body).byteLength),
				accept: "application/json, text/event-stream",
			},
			body,
		}),
		env,
	);
}

/** Decode one SDK tool result. Throws with the raw message when the reply is not a tool result. */
export async function toolResult(response: Response) {
	const message: unknown = await response.json();
	if (!isJSONRPCResultResponse(message) || !isCallToolResult(message.result))
		throw new Error(`Expected tool result: ${JSON.stringify(message)}`);
	return message.result;
}

/** Return the single text block of a mutation receipt or tool error, and assert there is one. */
export function textBlock(result: { content: readonly unknown[] }) {
	expect(result.content).toHaveLength(1);
	const [block] = result.content;
	if (
		typeof block !== "object" ||
		block === null ||
		!("type" in block) ||
		block.type !== "text" ||
		!("text" in block) ||
		typeof block.text !== "string"
	)
		throw new Error(`Expected one text block: ${JSON.stringify(block)}`);
	return block.text;
}

/**
 * Assert a successful mutation receipt whose structured content is exactly `{epoch, etag}`.
 * The text block must repeat the same JSON.
 */
export async function mutationReceipt(response: Response) {
	expect(response.status).toBe(200);
	const result = await toolResult(response);
	expect(result.isError).not.toBe(true);
	expect(JSON.parse(textBlock(result))).toEqual(result.structuredContent);
	return McpMutationOutputSchema.parse(result.structuredContent);
}

/**
 * Assert a successful `append_under_heading`, `replace_in_note`, or `set_task` receipt.
 * The structured content must match the partial-edit output schema. The text copy is the JSON
 * of `{epoch, etag, replayed?}` on its first line. Then it has one heading line and one line for
 * each edit, or one line when there is no evidence. It never repeats the `changes` JSON.
 */
export async function partialEditReceipt(response: Response) {
	expect(response.status).toBe(200);
	const result = await toolResult(response);
	expect(result.isError).not.toBe(true);
	const output = McpPartialEditOutputSchema.parse(result.structuredContent);
	const lines = textBlock(result).split("\n");
	const { changes, ...receipt } = output;
	expect(lines).toHaveLength(2 + (changes?.length ?? 0));
	expect(JSON.parse(lines[0] ?? "")).toEqual(receipt);
	expect(lines.slice(1).join("\n")).not.toContain('"changes"');
	return output;
}

/**
 * Assert a tool error with its code and epoch. The text block must start with `<code>: ` and
 * repeat the structured JSON without note content.
 */
export async function toolFailure(
	response: Response,
	epoch: string,
	code: string,
) {
	const result = await toolResult(response);
	expect(result.isError).toBe(true);
	expect(result.structuredContent).toMatchObject({ epoch, code });
	const [firstLine, ...rest] = textBlock(result).split("\n");
	expect(firstLine).toMatch(new RegExp(`^${code}: .+`));
	const { content, ...withoutContent } = McpToolErrorSchema.parse(
		result.structuredContent,
	);
	expect(JSON.parse(rest.join("\n"))).toEqual(
		content === undefined
			? withoutContent
			: { ...withoutContent, content_omitted: true },
	);
	return McpToolErrorSchema.parse(result.structuredContent);
}

/** Read the current epoch through an authenticated `list_notes` call. */
export async function currentEpoch(token: string): Promise<string> {
	const result = await toolResult(await callTool(token, "list_notes", {}));
	return McpListNotesResultSchema.parse(result.structuredContent).epoch;
}

/** Read exact current note content and ETag through `read_note`. */
export async function readNote(token: string, path: string) {
	const result = await toolResult(await callTool(token, "read_note", { path }));
	return McpReadNoteResultSchema.parse(result.structuredContent);
}

/**
 * Capture publication evidence for one path from the Durable Object without changing storage:
 * revisions, feed changes, the current file row, and stored receipts.
 */
export async function publishedRows(path: string) {
	const name = env.VAULT_OBJECT_NAME;
	if (name === undefined)
		throw new Error("VAULT_OBJECT_NAME is not configured");
	const vault = env.VAULTS.get(env.VAULTS.idFromName(name));
	return runInDurableObject(vault, (_instance, state) => ({
		revisions: state.storage.sql
			.exec(
				"SELECT rev, content, deleted, origin FROM revisions WHERE path = ? ORDER BY rev",
				path,
			)
			.toArray(),
		changes: state.storage.sql
			.exec(
				"SELECT op, rev, origin FROM changes WHERE path = ? ORDER BY seq",
				path,
			)
			.toArray(),
		files: state.storage.sql
			.exec(
				"SELECT rev, content, deleted, size FROM files WHERE path = ?",
				path,
			)
			.toArray(),
		receipts: state.storage.sql
			.exec(
				"SELECT key, status FROM receipts WHERE json_extract(body, '$.path') = ? ORDER BY key",
				path,
			)
			.toArray(),
	}));
}
