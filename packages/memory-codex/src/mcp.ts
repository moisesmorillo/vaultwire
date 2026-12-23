/**
 * Codex stdio MCP server for proposals, recall and owner-reviewed imports. The server runs inside the
 * local adapter. It uses the stored grant and never shows a token to the model. It never
 * registers the remote Vaultwire MCP endpoints.
 *
 * Codex starts the server in the plugin directory, and one Codex process can run many threads.
 * The server gets no thread from Codex. So on each call it looks for the thread records of its
 * Codex process that a `UserPromptSubmit` hook wrote after the server started. Exactly one such
 * record gives the thread. Two or more give the fixed `session_ambiguous` refusal.
 * @packageDocumentation
 */
import type { CodexProcess } from "@memory-codex/host-process";
import {
	listProcessRecords,
	type ProjectRecord,
	readProjectRecord,
} from "@memory-codex/project-directory";
import type { InheritCause } from "@memory-codex/rollout";
import {
	resolvePendingRuns,
	type TestRunOptions,
} from "@memory-codex/test-runs";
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
	importItem,
	MEMORY_IMPORT_TOOL,
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MEMORY_SERVER_INSTRUCTIONS,
	MemoryRecallToolInputSchema,
	type MemoryRuntime,
	type MemoryToolDefinition,
	packageVersion,
	proposeCandidate,
	type SessionContext,
	SessionNotFoundError,
	settlePendingFlush,
	settlePendingRefresh,
} from "@vaultwire/memory-core";

/** Name and version that the server reports in `initialize`. */
const SERVER_INFO = { name: "vaultwire-memory", version: packageVersion() };

/** Longest wait for core work after a tool call, in milliseconds, per the core exit contract. */
const SETTLE_MS = 10_000;

/**
 * Refusal when no hook of a thread of this Codex process wrote its record since the server
 * started, or when the thread changed during the call. The next prompt fixes it.
 */
const SESSION_NOT_STARTED = { reason: "session_not_started" } as const;

/**
 * Refusal when two or more threads of the Codex process wrote a record since the server
 * started. The server cannot know which thread calls, so it gives no memory to any of them.
 */
const SESSION_AMBIGUOUS = { reason: "session_ambiguous" } as const;

/**
 * Text of the `session_inherited` refusal for each cause. The thread held turns that the hooks
 * of this Codex process never saw, so the evidence of a candidate can come from those turns.
 */
const INHERITED_TEXT: Record<InheritCause, string> = {
	forked:
		"This thread is a fork. Its earlier turns came from another thread, so memory_propose is off here. Start a new thread to propose.",
	earlier_turns:
		"The memory hooks did not see the first turn of this thread. This happens after a resume in a new Codex process, or when the plugin got its hook trust during the thread. Start a new thread to propose.",
	no_rollout:
		"This thread has no rollout file, for example an ephemeral session. The plugin cannot check its earlier turns, so memory_propose is off here.",
	unverified:
		"The plugin cannot check the rollout file of this thread, so memory_propose is off here. Start a new thread to propose.",
};

/** Result of one thread key resolution. */
export type ThreadKeyResult =
	| { status: "found"; key: string }
	| { status: "none" }
	| { status: "ambiguous" };

/**
 * Resolve the thread of a tool call: the one open record of `codex` that a hook wrote at or
 * after `serverStartedAt` (epoch milliseconds). A record is open from the `UserPromptSubmit`
 * hook of a turn to its `Stop` hook, and only a thread in a turn calls a tool. No open record
 * gives `none`, and two or more give `ambiguous`. A record of an earlier process with the same
 * PID is older than the server, so it never counts.
 */
export async function resolveThreadKey(
	runtime: MemoryRuntime,
	codex: CodexProcess,
	serverStartedAt: number,
): Promise<ThreadKeyResult> {
	const records = (await listProcessRecords(runtime, codex.pid)).filter(
		(record) => record.open && record.writtenAt >= serverStartedAt,
	);
	if (records.length > 1) return { status: "ambiguous" };
	const [record] = records;
	return record === undefined
		? { status: "none" }
		: { status: "found", key: record.key };
}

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
	 * Resolve the thread of a tool call. The server calls it on each tool call and keeps no
	 * result, because the calling thread can change between calls.
	 */
	resolveSessionKey: () => Promise<ThreadKeyResult>;
	/** Rollout access for the pending test runs of the thread. */
	testRuns?: TestRunOptions;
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

/** Context of one tool call: the core session context and the thread record. */
interface ToolContext {
	/** Core session context. It attaches to the stored state and never resets it. */
	session: SessionContext;
	/** Record that the hook of the thread wrote. */
	record: ProjectRecord;
}

/**
 * Context of one tool call, or the fixed refusal reason when the server cannot name one
 * thread. The record must belong to the host session that the core state holds now.
 */
async function toolContext(
	runtime: MemoryRuntime,
	resolve: () => Promise<ThreadKeyResult>,
): Promise<
	ToolContext | typeof SESSION_NOT_STARTED | typeof SESSION_AMBIGUOUS
> {
	const found = await resolve();
	if (found.status === "ambiguous") return SESSION_AMBIGUOUS;
	if (found.status === "none") return SESSION_NOT_STARTED;
	const hostSessionId = await hostSessionOf(runtime, found.key);
	if (hostSessionId === undefined) return SESSION_NOT_STARTED;
	const record = await readProjectRecord(runtime, found.key, hostSessionId);
	if (record === undefined) return SESSION_NOT_STARTED;
	return {
		session: {
			sessionKey: found.key,
			hostSessionId,
			cwd: record.cwd,
			attach: true,
		},
		record,
	};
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

/**
 * Body of `memory_propose`: the core result, or a refusal with a fixed reason. Before the core
 * call, it reads the pending test runs of the thread again, so a long test run that ended
 * after its `PostToolUse` hook counts as evidence. An inherited thread gets the refusal with
 * its cause and a text that explains it.
 */
async function propose(
	runtime: MemoryRuntime,
	resolve: () => Promise<ThreadKeyResult>,
	testRuns: TestRunOptions,
	input: unknown,
) {
	try {
		const context = await toolContext(runtime, resolve);
		if (!("session" in context))
			return textResult({ status: "rejected", ...context }, true);
		const cause = context.record.inherited;
		if (cause !== null)
			return textResult(
				{
					status: "rejected",
					reason: "session_inherited",
					cause,
					message: INHERITED_TEXT[cause],
				},
				true,
			);
		await resolvePendingRuns(runtime, context.session, testRuns, "keep");
		const result = await proposeCandidate(runtime, context.session, input);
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
	resolve: () => Promise<ThreadKeyResult>,
	input: unknown,
) {
	try {
		const context = await toolContext(runtime, resolve);
		if (!("session" in context))
			return textResult({ status: "refused", ...context }, true);
		const parsed = MemoryRecallToolInputSchema.safeParse(input);
		if (!parsed.success)
			return textResult({ status: "refused", reason: "invalid_input" }, true);
		const outcome = await deliberateRecall(
			runtime,
			context.session,
			parsed.data.query,
		);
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

/**
 * Register one core tool definition on `server` with the always-valid argument check.
 *
 * @param readOnly - Mark the tool with the MCP `readOnlyHint` annotation. A client can use the
 * hint in its approval policy.
 */
function register(
	server: McpServer,
	definition: MemoryToolDefinition,
	body: (input: unknown) => Promise<ToolResult>,
	readOnly: boolean,
): void {
	server.registerTool(
		definition.name,
		{
			description: definition.description,
			...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
			inputSchema: fromJsonSchema(
				definition.inputSchema as JsonSchemaType,
				CORE_VALIDATES,
			),
		},
		async (input: unknown) => settled(() => body(input)),
	);
}

/**
 * Build the memory MCP server with its three tools. The caller connects a transport. A tool
 * failure returns a result with `isError`, never a protocol error, and never throws.
 */
export function createMemoryMcpServer(options: MemoryMcpOptions): McpServer {
	const server = new McpServer(SERVER_INFO, {
		instructions: MEMORY_SERVER_INSTRUCTIONS,
	});
	register(
		server,
		MEMORY_PROPOSE_TOOL,
		(input) =>
			propose(
				options.runtime,
				options.resolveSessionKey,
				options.testRuns ?? {},
				input,
			),
		false,
	);
	register(
		server,
		MEMORY_RECALL_TOOL,
		(input) => recall(options.runtime, options.resolveSessionKey, input),
		true,
	);
	register(
		server,
		MEMORY_IMPORT_TOOL,
		async (input) => {
			try {
				const context = await toolContext(
					options.runtime,
					options.resolveSessionKey,
				);
				if (!("session" in context))
					return textResult({ refused: "unavailable" }, true);
				const result = await importItem(
					options.runtime,
					context.session,
					input,
				);
				return textResult(result, "refused" in result);
			} catch {
				return textResult({ refused: "unavailable" }, true);
			}
		},
		false,
	);
	return server;
}
