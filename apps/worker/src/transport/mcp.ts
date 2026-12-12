import {
	fromJsonSchema,
	type JsonSchemaType,
	McpServer,
} from "@modelcontextprotocol/server";
import type {
	AuthorizationContext,
	FileFailure,
	McpGetHistoryInput,
	McpListBasesInput,
	McpListNotesInput,
	McpReadBaseInput,
	McpReadNoteInput,
	McpSearchNotesInput,
	McpValidateBaseInput,
} from "@vaultwire/protocol";
import {
	AppendUnderHeadingRequestSchema,
	AppendUnderHeadingToolSchema,
	classifyFilePath,
	encodeFileFailure,
	McpAppendToNoteInputSchema,
	McpAppendToNoteToolSchema,
	McpCreateBaseInputSchema,
	McpCreateBaseToolSchema,
	McpCreateNoteInputSchema,
	McpCreateNoteToolSchema,
	McpDeleteBaseInputSchema,
	McpDeleteBaseToolSchema,
	McpDeleteNoteInputSchema,
	McpDeleteNoteToolSchema,
	McpGetHistoryInputSchema,
	McpGetHistoryToolSchema,
	McpHistoryOutputSchema,
	McpListBasesInputSchema,
	McpListBasesOutputSchema,
	McpListBasesToolSchema,
	McpListNotesInputSchema,
	McpListNotesOutputSchema,
	McpListNotesToolSchema,
	McpMutationOutputToolSchema,
	McpReadBaseInputSchema,
	McpReadBaseOutputSchema,
	McpReadBaseToolSchema,
	McpReadNoteInputSchema,
	McpReadNoteOutputSchema,
	McpReadNoteToolSchema,
	McpRestoreNoteInputSchema,
	McpRestoreNoteToolSchema,
	McpSearchNotesInputSchema,
	McpSearchNotesOutputSchema,
	McpSearchNotesToolSchema,
	McpToolErrorSchema,
	McpUpdateBaseInputSchema,
	McpUpdateBaseToolSchema,
	McpUpdateNoteInputSchema,
	McpUpdateNoteToolSchema,
	McpValidateBaseInputSchema,
	McpValidateBaseOutputSchema,
	McpValidateBaseToolSchema,
} from "@vaultwire/protocol";
import type { AdmissionByteReservation } from "@worker/application/admission-budget";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	createMcpBase,
	deleteMcpBase,
	listMcpBases,
	readMcpBase,
	updateMcpBase,
	validateMcpBase,
} from "@worker/application/mcp-bases";
import type {
	McpMutationGateway,
	McpMutationOutcome,
} from "@worker/application/mcp-mutations";
import {
	appendMcpNote,
	appendUnderHeadingMcpNote,
	createMcpNote,
	deleteMcpNote,
	restoreMcpNote,
	updateMcpNote,
} from "@worker/application/mcp-mutations";
import type {
	McpNotesGateway,
	McpReadOutcome,
	McpReadOwner,
} from "@worker/application/mcp-notes";
import {
	currentMcpEpoch,
	historyMcpNote,
	listMcpNotes,
	readMcpNote,
	searchMcpNotes,
} from "@worker/application/mcp-notes";

/** Preserve section 8 vault conventions in each stateless initialize exchange. */
const MCP_INSTRUCTIONS = [
	"Use Agents/ for agent notes and Agents/Log/YYYY-MM-DD.md for daily logs.",
	"New notes need frontmatter with created and source fields.",
	"Search before you create a note.",
	"Pass the exact ETag from read_note to update_note and append_under_heading.",
	"Always generate a fresh idempotency key for each append. Reuse that key only to retry the same append with the same text. Receipts last 30 days. A retry after receipt expiry can append the text again.",
].join(" ");

/** One Worker scope policy for mutation dispatch and invalid-input refusals. */
const MCP_MUTATION_SCOPES = new Map<string, "vault:write" | "vault:delete">([
	["create_note", "vault:write"],
	["update_note", "vault:write"],
	["append_to_note", "vault:write"],
	["append_under_heading", "vault:write"],
	["delete_note", "vault:delete"],
	["restore_note", "vault:write"],
	["create_base", "vault:write"],
	["update_base", "vault:write"],
	["delete_base", "vault:delete"],
]);

/** Select the mutation scope before SDK argument validation can return a tool error. */
export function mcpMutationScope(name: unknown) {
	return typeof name === "string" ? MCP_MUTATION_SCOPES.get(name) : undefined;
}

/** Tool name and optional vault path that identify one failing call in the error log. */
export interface McpToolErrorContext {
	/** Registered MCP tool name. */
	tool: string;
	/** Caller-supplied vault path; never note content. Absent for tools without a path. */
	path?: string | undefined;
}

/** Read a string `path` member from untrusted tool input for logging only. */
export function inputPath(input: unknown): string | undefined {
	return typeof input === "object" &&
		input !== null &&
		"path" in input &&
		typeof input.path === "string"
		? input.path
		: undefined;
}

/**
 * Build the text that repeats a failure for clients that show only `content`.
 * The first line is `<code>: <message>`; the rest is the exact `structuredContent` JSON.
 */
export function toolErrorText(structured: { code: string; message?: string }) {
	return `${structured.code}: ${structured.message ?? structured.code}\n${JSON.stringify(structured)}`;
}

/**
 * Write one structured warning for a tool error. It carries only the event name, code, tool
 * name, and caller-supplied path, so no note content or failure details reach the log.
 */
export function logToolError(code: string, context: McpToolErrorContext) {
	console.warn(
		JSON.stringify({
			event: "mcp_tool_error",
			code,
			tool: context.tool,
			path: context.path,
		}),
	);
}

/**
 * Preserve canonical authorized failure details and repeat them as one text block.
 * `structuredContent` is the canonical payload; the text block exists because some clients show
 * only `content` when `isError` is true. Logs one warning per call.
 */
function toolFailure(
	failure:
		| FileFailure
		| { kind: "result_too_large" }
		| { kind: "internal_error" },
	epoch: string,
	context: McpToolErrorContext,
	createOnly = false,
) {
	const body =
		failure.kind === "result_too_large"
			? {
					error: failure.kind,
					message: "Narrow the request to reduce the result size.",
				}
			: encodeFileFailure(failure).body;
	const { error, ...details } = body;
	const occupied = createOnly && error === "precondition_failed";
	const structuredContent = McpToolErrorSchema.parse({
		epoch,
		...details,
		...(occupied
			? {
					content: undefined,
					message: encodeFileFailure({ kind: "path_occupied" }).body.message,
				}
			: {}),
		code: occupied ? "path_occupied" : error,
	});
	logToolError(structuredContent.code, context);
	return {
		content: [
			{ type: "text" as const, text: toolErrorText(structuredContent) },
		],
		isError: true,
		structuredContent,
	};
}

/** Classify canonical mutation validation failures that need a specific public condition. */
export function mutationInputFailure(
	name: unknown,
	input: unknown,
): FileFailure | undefined {
	const schema =
		name === "create_base"
			? McpCreateBaseInputSchema
			: name === "update_base"
				? McpUpdateBaseInputSchema
				: name === "create_note"
					? McpCreateNoteInputSchema
					: name === "update_note"
						? McpUpdateNoteInputSchema
						: name === "append_to_note"
							? McpAppendToNoteInputSchema
							: name === "append_under_heading"
								? AppendUnderHeadingRequestSchema
								: undefined;
	if (!schema) return undefined;
	const parsed = schema.safeParse(input);
	if (parsed.success) return undefined;
	if (
		(name === "append_to_note" || name === "append_under_heading") &&
		(typeof input !== "object" ||
			input === null ||
			!("idempotency_key" in input))
	)
		return { kind: "idempotency_key_required" };
	if (
		parsed.error.issues.some(
			(issue) =>
				issue.code === "custom" && issue.params?.failure === "text_too_large",
		)
	)
		return { kind: "text_too_large" };
	return undefined;
}

/** Transfer read ownership before output and resolve failures with the current epoch. */
async function toolOutcome<T extends object>(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	outcome: McpReadOutcome<T>,
	reportBoundaryFailure: (kind: string) => void,
	adoptReadOwner: (owner: McpReadOwner) => void,
	context: McpToolErrorContext,
) {
	if (!identity.scopes.includes("vault:read")) {
		reportBoundaryFailure("forbidden_scope");
		throw new Error("forbidden_scope");
	}
	if (outcome.owner) adoptReadOwner(outcome.owner);
	if (outcome.ok)
		return {
			content: [],
			structuredContent: { epoch: outcome.epoch, ...outcome.value },
		};
	const current = await currentMcpEpoch(gateway, identity);
	if (!current.ok) {
		reportBoundaryFailure(current.failure.kind);
		throw new Error(current.failure.kind);
	}
	return toolFailure(outcome.failure, current.epoch, context);
}

/** Build the MCP server and transfer each read owner to response production. */
export function createMcpServer(
	identity: AuthorizationContext,
	gateway: McpNotesGateway,
	store: BlobContentStore,
	adoptReadOwner: (owner: McpReadOwner) => void,
	responseProduction: Promise<void>,
	resolveResponseProduction: () => void,
	signal?: AbortSignal,
	reportBoundaryFailure: (kind: string) => void = () => {},
	admissionReservation?: AdmissionByteReservation,
	publicWorkerOrigin?: string,
): McpServer {
	const server = new McpServer(
		{ name: "vaultwire", version: "1.0.0" },
		{ instructions: MCP_INSTRUCTIONS },
	);
	const mutationGateway: McpMutationGateway = gateway;
	/** Transfer one mutation owner and encode its authorized receipt or failure. */
	const mutationResult = async (
		outcome: McpMutationOutcome,
		createOnly: boolean,
		context: McpToolErrorContext,
	) => {
		adoptReadOwner({
			...outcome.owner,
			finish: async (completion) => {
				try {
					return await outcome.owner.finish(completion);
				} finally {
					resolveResponseProduction();
				}
			},
		});
		if (outcome.ok) {
			const structuredContent = { epoch: outcome.epoch, etag: outcome.etag };
			return {
				content: [
					{ type: "text" as const, text: JSON.stringify(structuredContent) },
				],
				structuredContent,
			};
		}
		if (
			outcome.failure.kind === "forbidden_scope" ||
			outcome.failure.kind === "revoked"
		) {
			reportBoundaryFailure(outcome.failure.kind);
			throw new Error(outcome.failure.kind);
		}
		if (outcome.epoch === undefined) {
			reportBoundaryFailure(outcome.failure.kind);
			throw new Error(outcome.failure.kind);
		}
		return toolFailure(outcome.failure, outcome.epoch, context, createOnly);
	};
	/** Enforce the tool scope in Worker before calling the durable application path. */
	const mutationCall = async (
		name: string,
		run: () => Promise<McpMutationOutcome>,
		createOnly = false,
		noteInput?: unknown,
		pathInput: unknown = noteInput,
	) => {
		const context = { tool: name, path: inputPath(pathInput) };
		const scope = mcpMutationScope(name);
		if (scope === undefined || !identity.scopes.includes(scope)) {
			reportBoundaryFailure("forbidden_scope");
			throw new Error("forbidden_scope");
		}
		const notePath =
			typeof noteInput === "object" &&
			noteInput !== null &&
			"path" in noteInput &&
			typeof noteInput.path === "string"
				? noteInput.path
				: undefined;
		if (notePath !== undefined && classifyFilePath(notePath) === "base") {
			const operation =
				name === "delete_note"
					? "delete"
					: name === "restore_note"
						? "restore"
						: "put";
			const current = await mutationGateway.getCurrentEpoch(
				identity,
				operation,
			);
			if (!current.ok) {
				reportBoundaryFailure(current.failure.kind);
				throw new Error(current.failure.kind);
			}
			resolveResponseProduction();
			return toolFailure(
				{ kind: "invalid_request" },
				current.current_epoch,
				context,
			);
		}
		return mutationResult(await run(), createOnly, context);
	};
	server.registerTool(
		"create_note",
		{
			description: "Create a note only at an absent path and current epoch.",
			inputSchema: fromJsonSchema(McpCreateNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"create_note",
				() =>
					createMcpNote(
						mutationGateway,
						identity,
						McpCreateNoteInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				true,
				input,
			),
	);
	server.registerTool(
		"update_note",
		{
			description: "Replace a note at its exact current ETag.",
			inputSchema: fromJsonSchema(McpUpdateNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"update_note",
				() =>
					updateMcpNote(
						mutationGateway,
						identity,
						McpUpdateNoteInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"append_to_note",
		{
			description: "Append one immutable payload using its required retry key.",
			inputSchema: fromJsonSchema(McpAppendToNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"append_to_note",
				() =>
					appendMcpNote(
						mutationGateway,
						identity,
						McpAppendToNoteInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"append_under_heading",
		{
			description:
				"Append UTF-8 text under the first matching heading at the supplied ETag. `heading` is the heading text without `#` markers; one leading marker such as `## ` is tolerated when no heading matches exactly. Reuse its key only to retry the same request.",
			inputSchema: fromJsonSchema(
				AppendUnderHeadingToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"append_under_heading",
				() =>
					appendUnderHeadingMcpNote(
						mutationGateway,
						identity,
						AppendUnderHeadingRequestSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"delete_note",
		{
			description: "Delete a note at its exact current ETag.",
			inputSchema: fromJsonSchema(McpDeleteNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"delete_note",
				() =>
					deleteMcpNote(
						mutationGateway,
						identity,
						McpDeleteNoteInputSchema.parse(input),
						responseProduction,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"restore_note",
		{
			description:
				"Restore a retained revision under exact current and source ETags.",
			inputSchema: fromJsonSchema(McpRestoreNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"restore_note",
				() =>
					restoreMcpNote(
						mutationGateway,
						identity,
						McpRestoreNoteInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"list_notes",
		{
			description:
				"List live Markdown and Canvas notes. Results include an HTTPS open URL when the configured origin and path support the bridge. Set include_url to false to omit URLs.",
			inputSchema: fromJsonSchema(McpListNotesToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpListNotesOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpListNotesInput = McpListNotesInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await listMcpNotes(
					gateway,
					identity,
					parsed.prefix,
					parsed.include_large,
					signal,
					parsed.include_url !== false,
					publicWorkerOrigin,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "list_notes" },
			);
		},
	);
	server.registerTool(
		"read_note",
		{
			description:
				"Read a note or a bounded UTF-16 fragment. Results include an HTTPS open URL when the configured origin and path support the bridge. Set include_url to false to omit the URL.",
			inputSchema: fromJsonSchema(McpReadNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpReadNoteOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpReadNoteInput = McpReadNoteInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await readMcpNote(
					gateway,
					identity,
					parsed,
					store,
					signal,
					publicWorkerOrigin,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "read_note", path: parsed.path },
			);
		},
	);
	server.registerTool(
		"search_notes",
		{
			description:
				"Search note content using literal substring semantics. Results include HTTPS open URLs when the configured origin and path support the bridge. Set include_url to false to omit URLs.",
			inputSchema: fromJsonSchema(McpSearchNotesToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpSearchNotesOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			const parsed: McpSearchNotesInput =
				McpSearchNotesInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await searchMcpNotes(
					gateway,
					identity,
					parsed.query,
					parsed.limit,
					signal,
					parsed.include_url !== false,
					publicWorkerOrigin,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "search_notes" },
			);
		},
	);
	server.registerTool(
		"get_history",
		{
			description: "List retained revisions for a note.",
			inputSchema: fromJsonSchema(McpGetHistoryToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpHistoryOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpGetHistoryInput = McpGetHistoryInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await historyMcpNote(gateway, identity, parsed.path, signal),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "get_history", path: parsed.path },
			);
		},
	);
	server.registerTool(
		"list_bases",
		{
			description: "List live native Base metadata only.",
			inputSchema: fromJsonSchema(McpListBasesToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpListBasesOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpListBasesInput = McpListBasesInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await listMcpBases(
					gateway,
					identity,
					parsed.prefix,
					parsed.include_large,
					signal,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "list_bases" },
			);
		},
	);
	server.registerTool(
		"read_base",
		{
			description:
				"Read raw Base text or a bounded fragment at its current revision.",
			inputSchema: fromJsonSchema(McpReadBaseToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpReadBaseOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpReadBaseInput = McpReadBaseInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await readMcpBase(gateway, identity, parsed, store, signal),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "read_base", path: parsed.path },
			);
		},
	);
	server.registerTool(
		"create_base",
		{
			description:
				"Create raw Base YAML only at an absent path and current epoch.",
			inputSchema: fromJsonSchema(McpCreateBaseToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"create_base",
				() =>
					createMcpBase(
						mutationGateway,
						identity,
						McpCreateBaseInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				true,
				undefined,
				input,
			),
	);
	server.registerTool(
		"update_base",
		{
			description: "Replace raw Base YAML only at its exact current ETag.",
			inputSchema: fromJsonSchema(McpUpdateBaseToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"update_base",
				() =>
					updateMcpBase(
						mutationGateway,
						identity,
						McpUpdateBaseInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				undefined,
				input,
			),
	);
	server.registerTool(
		"delete_base",
		{
			description:
				"Delete a Base only at its exact current ETag. Requires vault:delete.",
			inputSchema: fromJsonSchema(McpDeleteBaseToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpMutationOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"delete_base",
				() =>
					deleteMcpBase(
						mutationGateway,
						identity,
						McpDeleteBaseInputSchema.parse(input),
						responseProduction,
					),
				false,
				undefined,
				input,
			),
	);
	server.registerTool(
		"validate_base",
		{
			description:
				"Check bounded Base YAML structure only. This tool does not evaluate formulas or return parsed data.",
			inputSchema: fromJsonSchema(McpValidateBaseToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpValidateBaseOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			const parsed: McpValidateBaseInput =
				McpValidateBaseInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await validateMcpBase(gateway, identity, parsed, signal),
				reportBoundaryFailure,
				adoptReadOwner,
				{ tool: "validate_base", path: inputPath(parsed) },
			);
		},
	);
	return server;
}
