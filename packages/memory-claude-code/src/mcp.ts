/**
 * Plugin stdio MCP server for proposals, recall and owner-reviewed imports. The server runs inside the local adapter. It uses the
 * stored grant and never shows a token to the model. It never registers the remote Vaultwire
 * MCP endpoints.
 * @packageDocumentation
 */

import { performance } from "node:perf_hooks";
import {
	readInheritedRecord,
	refreshInherited,
} from "@memory-claude-code/inherited";
import type { InheritCause } from "@memory-claude-code/transcript";
import {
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
	packageVersion,
	proposeCandidate,
	type SessionContext,
	SessionNotFoundError,
	settlePendingFlush,
	settlePendingRefresh,
	textFingerprint,
} from "@vaultwire/memory-core";

/** Name and version that the server reports in `initialize`. */
const SERVER_INFO = { name: "vaultwire-memory", version: packageVersion() };

/**
 * Tool metadata that keeps the description and the schema in each model request. Without it,
 * Claude Code shows only the tool name, and the model searches for the tool first. Then no model
 * proposed a memory on its own (probe with 2.1.348, 2026-12-15). A user setting can override it.
 */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };

/** Longest wait for core work after a tool call, in milliseconds, per the core exit contract. */
const SETTLE_MS = 10_000;

/**
 * Refusal when no hook of this Claude Code session stored its state yet, or when the session
 * changed during the call. It is not an enrollment problem: the next prompt fixes it.
 */
const SESSION_NOT_STARTED = { reason: "session_not_started" } as const;

/**
 * Text of the `session_inherited` refusal for each cause. The plugin cannot tell which facts
 * the earlier turns of this host session recalled, so a candidate could copy one of them.
 */
const INHERITED_TEXT: Record<InheritCause | "not_ready", string> = {
	not_ready:
		"Memory is not ready in this session yet. Try again after the next prompt.",
	no_transcript:
		"Claude Code gave no transcript for this session. The plugin cannot check the recalled facts of earlier turns, so memory_propose is off here. Start a new session to propose.",
	too_large:
		"The transcript of this session is too large to check for the recalled facts of earlier turns, so memory_propose is off here. Start a new session to propose.",
	unverified:
		"The plugin cannot check the transcript of this session for the recalled facts of earlier turns, so memory_propose is off here. Start a new session to propose.",
};

/** Refusal with the cause `not_ready` and its text. */
function notReady(): Record<string, string> {
	return {
		status: "rejected",
		reason: "session_inherited",
		cause: "not_ready",
		message: INHERITED_TEXT.not_ready,
	};
}

/**
 * Local refusal of a candidate against the inherited record of the host session of
 * `context`, or `undefined` when the core check can go on.
 *
 * - No record of this host session gives the cause `not_ready`: no hook recorded the check.
 * - The record of a fork that waits for `Stop` gives `not_ready`: its transcript does not hold
 *   the blocks of the parent yet.
 * - Another pending record makes the server read the transcript now, with the same limits. A
 *   read that is still pending gives `not_ready`.
 * - A record with a cause gives that cause.
 * - A `learning` equal, by core fingerprint, to a condition or learning of a transcript block
 *   gives the core reason `injected_fact`. Input without a string `learning` passes, and the
 *   core schema check then refuses it.
 *
 * Throws when the server cannot store the new record.
 */
async function inheritedRefusal(
	options: MemoryMcpOptions,
	context: SessionContext,
	input: unknown,
): Promise<Record<string, string> | undefined> {
	const { runtime } = options;
	let record = await readInheritedRecord(
		runtime,
		context.sessionKey,
		context.hostSessionId,
	);
	if (record?.wait_for_stop === true) return notReady();
	if (record !== undefined && record.pending !== null)
		record = await refreshInherited(
			runtime,
			{
				sessionKey: context.sessionKey,
				hostSessionId: context.hostSessionId,
				transcriptPath: record.pending,
				configDir: options.claudeConfigDir,
			},
			runtime.monotonic ?? (() => performance.now()),
		);
	const cause =
		record === undefined || record.pending !== null
			? "not_ready"
			: record.cause;
	if (cause !== null)
		return {
			status: "rejected",
			reason: "session_inherited",
			cause,
			message: INHERITED_TEXT[cause],
		};
	const learning = (input as { learning?: unknown } | null)?.learning;
	if (
		typeof learning === "string" &&
		record?.fingerprints.includes(textFingerprint(learning))
	)
		return { status: "rejected", reason: "injected_fact" };
	return undefined;
}

/**
 * Validator that accepts every argument value. The SDK lists the JSON Schema of each tool, but
 * the core checks the arguments itself, so a bad value gets the core rejection JSON instead of
 * an SDK validation text.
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
	 * Resolve the session key of the Claude Code process, or `undefined`. The server calls it on
	 * each tool call and keeps no result, because the resolver knows when a key is certain.
	 */
	resolveSessionKey: () => Promise<string | undefined>;
	/** Repository directory: `CLAUDE_PROJECT_DIR`, else the process working directory. */
	cwd: string;
	/**
	 * Claude Code config directory that holds the transcripts. Defaults to
	 * `$CLAUDE_CONFIG_DIR`, else `~/.claude`. Tests set it.
	 */
	claudeConfigDir?: string;
	/**
	 * Test seam: runs after each host session lookup, before the core call. Tests use it to
	 * start a newer session at that point. Production leaves it out.
	 */
	afterHostSession?: () => Promise<void>;
}

/** Text result of one tool call: the JSON of `value`, marked as an error when `failed`. */
function textResult(value: unknown, failed: boolean) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(value) }],
		isError: failed,
	};
}

/**
 * Session context of one tool call, or `undefined` when memory is off or no hook stored a
 * state yet. The host session ID is the one that the last hook stored under the session key.
 * It is read again for each call, so after a `/clear` the tools follow the new session. The
 * context attaches to that state, so a call never resets the state of a newer session.
 */
async function toolContext(
	options: MemoryMcpOptions,
	sessionKey: () => Promise<string | undefined>,
): Promise<SessionContext | undefined> {
	const key = await sessionKey();
	if (key === undefined) return undefined;
	const hostSessionId = await hostSessionOf(options.runtime, key);
	if (hostSessionId === undefined) return undefined;
	await options.afterHostSession?.();
	return {
		sessionKey: key,
		hostSessionId,
		cwd: options.cwd,
		attach: true,
	};
}

/**
 * Run one tool body, then wait for core work that outlives it, such as a token refresh that
 * must store the rotated token. The host can stop the server at any time after the reply.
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
 * call, it checks the inherited record of the host session ({@link inheritedRefusal}).
 */
async function propose(
	options: MemoryMcpOptions,
	sessionKey: () => Promise<string | undefined>,
	input: unknown,
) {
	try {
		const context = await toolContext(options, sessionKey);
		if (context === undefined)
			return textResult({ status: "rejected", ...SESSION_NOT_STARTED }, true);
		const refusal = await inheritedRefusal(options, context, input);
		if (refusal !== undefined) return textResult(refusal, true);
		const result = await proposeCandidate(options.runtime, context, input);
		return textResult(result, result.status !== "staged");
	} catch (error) {
		return error instanceof SessionNotFoundError
			? textResult({ status: "rejected", ...SESSION_NOT_STARTED }, true)
			: textResult({ status: "rejected", reason: "staging_failed" }, true);
	}
}

/** Body of `memory_recall`: the reference block, or a refusal with a fixed reason. */
async function recall(
	options: MemoryMcpOptions,
	sessionKey: () => Promise<string | undefined>,
	input: unknown,
) {
	try {
		const context = await toolContext(options, sessionKey);
		if (context === undefined)
			return textResult({ status: "refused", ...SESSION_NOT_STARTED }, true);
		const parsed = MemoryRecallToolInputSchema.safeParse(input);
		if (!parsed.success)
			return textResult({ status: "refused", reason: "invalid_input" }, true);
		const outcome = await deliberateRecall(
			options.runtime,
			context,
			parsed.data.query,
		);
		return outcome.status === "ok"
			? { content: [{ type: "text" as const, text: outcome.text }] }
			: textResult(outcome, true);
	} catch (error) {
		return error instanceof SessionNotFoundError
			? textResult({ status: "refused", ...SESSION_NOT_STARTED }, true)
			: textResult({ status: "refused", reason: "unavailable" }, true);
	}
}

/**
 * Build the memory MCP server with its three tools. The caller connects a transport. Tool
 * failures return a result with `isError`, never a protocol error, and never throw.
 */
export function createMemoryMcpServer(options: MemoryMcpOptions): McpServer {
	const server = new McpServer(SERVER_INFO, {
		instructions: MEMORY_SERVER_INSTRUCTIONS,
	});
	const sessionKey = options.resolveSessionKey;
	server.registerTool(
		MEMORY_PROPOSE_TOOL.name,
		{
			description: MEMORY_PROPOSE_TOOL.description,
			_meta: ALWAYS_LOAD,
			inputSchema: fromJsonSchema(
				MEMORY_PROPOSE_TOOL.inputSchema as JsonSchemaType,
				CORE_VALIDATES,
			),
		},
		async (input: unknown) =>
			settled(() => propose(options, sessionKey, input)),
	);
	server.registerTool(
		MEMORY_RECALL_TOOL.name,
		{
			description: MEMORY_RECALL_TOOL.description,
			_meta: ALWAYS_LOAD,
			inputSchema: fromJsonSchema(
				MEMORY_RECALL_TOOL.inputSchema as JsonSchemaType,
				CORE_VALIDATES,
			),
		},
		async (input: unknown) => settled(() => recall(options, sessionKey, input)),
	);
	server.registerTool(
		MEMORY_IMPORT_TOOL.name,
		{
			description: MEMORY_IMPORT_TOOL.description,
			inputSchema: fromJsonSchema(
				MEMORY_IMPORT_TOOL.inputSchema as JsonSchemaType,
				CORE_VALIDATES,
			),
		},
		async (input: unknown) =>
			settled(async () => {
				try {
					const context = await toolContext(options, sessionKey);
					if (context === undefined)
						return textResult({ refused: "unavailable" }, true);
					const result = await importItem(options.runtime, context, input);
					return textResult(result, "refused" in result);
				} catch {
					return textResult({ refused: "unavailable" }, true);
				}
			}),
	);
	return server;
}
