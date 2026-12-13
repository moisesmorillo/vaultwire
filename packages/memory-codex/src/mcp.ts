/**
 * Plugin stdio MCP server of the Codex plugin, with the two local memory tools: the
 * staging-only `memory_propose` and the deliberate `memory_recall`. The server runs inside the
 * local adapter. It uses the stored grant and never shows a token to the model. It never
 * registers the remote Vaultwire MCP endpoints.
 *
 * Codex starts the server in the plugin directory. So the server takes the host session ID from
 * the core state (`hostSessionOf`) and the project directory from the record of the
 * `UserPromptSubmit` hook of that session.
 * @packageDocumentation
 */
import { readProjectDirectory } from "@memory-codex/project-directory";
import {
	type CallToolResult,
	fromJsonSchema,
	type JsonSchemaType,
	type JsonSchemaValidator,
	type jsonSchemaValidator,
	McpServer,
} from "@modelcontextprotocol/server";
import {
	deliberateRecall,
	hostSessionOf,
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MemoryRecallToolInputSchema,
	type MemoryRuntime,
	type MemoryToolDefinition,
	proposeCandidate,
	type SessionContext,
	SessionNotFoundError,
	settlePendingFlush,
	settlePendingRefresh,
} from "@vaultwire/memory-core";

/** Name and version that the server reports in `initialize`. */
const SERVER_INFO = { name: "vaultwire-memory", version: "0.0.0" };

/** Longest wait for core work after a tool call, in milliseconds, per the core exit contract. */
const SETTLE_MS = 10_000;

/**
 * Refusal when no hook of this Codex session stored its state and project directory yet, or
 * when the session changed during the call. The next prompt fixes it.
 */
const SESSION_NOT_STARTED = { reason: "session_not_started" } as const;

/**
 * Validator that accepts every argument value. The SDK lists the JSON Schema of each tool, but
 * the core checks the arguments itself. So a bad value gets the core refusal JSON, not an SDK
 * validation text.
 */
const CORE_VALIDATES: jsonSchemaValidator = {
	/** Return a validator that accepts `input` as it is. */
	getValidator<T>(): JsonSchemaValidator<T> {
		return (input) => ({
			valid: true,
			data: input as T,
			errorMessage: undefined,
		});
	},
};

/** Values of one MCP server process. */
export interface MemoryMcpOptions {
	/** Core runtime. */
	runtime: MemoryRuntime;
	/**
	 * Resolve the session key of the nearest Codex process, or `undefined`. The server calls it
	 * on each tool call until it returns a key, then keeps that key.
	 */
	resolveSessionKey: () => Promise<string | undefined>;
}

/** Result of one tool call: one text block, with `isError` for a refusal or a failure. */
type ToolResult = CallToolResult;

/** Text result of one tool call: the JSON of `value`, marked as an error when `failed`. */
function textResult(value: unknown, failed: boolean): ToolResult {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(value) }],
		isError: failed,
	};
}

/**
 * Session context of one tool call, or `undefined` when memory is off or no hook stored a state
 * and project directory yet. It reads the host session ID again for each call, so the tools
 * follow a new session of the same Codex process. The context attaches to that state, so a
 * call never resets the state of a newer session.
 */
async function toolContext(
	runtime: MemoryRuntime,
	sessionKey: () => Promise<string | undefined>,
): Promise<SessionContext | undefined> {
	const key = await sessionKey();
	if (key === undefined) return undefined;
	const hostSessionId = await hostSessionOf(runtime, key);
	if (hostSessionId === undefined) return undefined;
	const cwd = await readProjectDirectory(runtime, key, hostSessionId);
	if (cwd === undefined) return undefined;
	return { sessionKey: key, hostSessionId, cwd, attach: true };
}

/**
 * Run one tool body, then wait for core work that outlives it, such as a token refresh that
 * must store the rotated token. Codex can stop the server at any time after the reply.
 */
async function settled<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} finally {
		await settlePendingFlush(SETTLE_MS);
		await settlePendingRefresh(SETTLE_MS);
	}
}

/** Body of `memory_propose`: the core result, or a refusal with a fixed reason. */
async function propose(
	runtime: MemoryRuntime,
	sessionKey: () => Promise<string | undefined>,
	input: unknown,
) {
	try {
		const context = await toolContext(runtime, sessionKey);
		if (context === undefined)
			return textResult({ status: "rejected", ...SESSION_NOT_STARTED }, true);
		const result = await proposeCandidate(runtime, context, input);
		return textResult(result, result.status !== "staged");
	} catch (error) {
		return error instanceof SessionNotFoundError
			? textResult({ status: "rejected", ...SESSION_NOT_STARTED }, true)
			: textResult({ status: "rejected", reason: "staging_failed" }, true);
	}
}

/** Body of `memory_recall`: the reference block, or a refusal with a fixed reason. */
async function recall(
	runtime: MemoryRuntime,
	sessionKey: () => Promise<string | undefined>,
	input: unknown,
) {
	try {
		const context = await toolContext(runtime, sessionKey);
		if (context === undefined)
			return textResult({ status: "refused", ...SESSION_NOT_STARTED }, true);
		const parsed = MemoryRecallToolInputSchema.safeParse(input);
		if (!parsed.success)
			return textResult({ status: "refused", reason: "invalid_input" }, true);
		const outcome = await deliberateRecall(runtime, context, parsed.data.query);
		return outcome.status === "ok"
			? ({
					content: [{ type: "text", text: outcome.text }],
				} satisfies ToolResult)
			: textResult(outcome, true);
	} catch (error) {
		return error instanceof SessionNotFoundError
			? textResult({ status: "refused", ...SESSION_NOT_STARTED }, true)
			: textResult({ status: "refused", reason: "unavailable" }, true);
	}
}

/** Register one core tool definition on `server` with the always-valid argument check. */
function register(
	server: McpServer,
	definition: MemoryToolDefinition,
	body: (input: unknown) => Promise<ToolResult>,
): void {
	server.registerTool(
		definition.name,
		{
			description: definition.description,
			inputSchema: fromJsonSchema(
				definition.inputSchema as JsonSchemaType,
				CORE_VALIDATES,
			),
		},
		async (input: unknown) => settled(() => body(input)),
	);
}

/**
 * Build the memory MCP server with its two tools. The caller connects a transport. A tool
 * failure returns a result with `isError`, never a protocol error, and never throws.
 */
export function createMemoryMcpServer(options: MemoryMcpOptions): McpServer {
	const server = new McpServer(SERVER_INFO);
	let found: string | undefined;
	/** Session key: the kept key, else a new resolution. A failure is never kept. */
	const sessionKey = async () => {
		found ??= await options.resolveSessionKey();
		return found;
	};
	register(server, MEMORY_PROPOSE_TOOL, (input) =>
		propose(options.runtime, sessionKey, input),
	);
	register(server, MEMORY_RECALL_TOOL, (input) =>
		recall(options.runtime, sessionKey, input),
	);
	return server;
}
