import {
	CLIENT_INFO_META_KEY,
	fromJsonSchema,
	type Implementation,
	type JsonSchemaType,
	LATEST_PROTOCOL_VERSION,
	McpServer,
	type McpServerOptions,
	PROTOCOL_VERSION_META_KEY,
	SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/server";
import type { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type {
	AuthorizationContext,
	EditChanges,
	FileFailure,
	McpGetHistoryInput,
	McpListAttachmentsInput,
	McpListBasesInput,
	McpListNotesInput,
	McpQueryNotesInput,
	McpReadAttachmentInput,
	McpReadBaseInput,
	McpReadNoteInput,
	McpReadNotesInput,
	McpReadSectionInput,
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
	McpBeginAttachmentUploadInputSchema,
	McpBeginAttachmentUploadOutputSchema,
	McpBeginAttachmentUploadToolSchema,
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
	McpListAttachmentsInputSchema,
	McpListAttachmentsOutputSchema,
	McpListAttachmentsToolSchema,
	McpListBasesInputSchema,
	McpListBasesOutputSchema,
	McpListBasesToolSchema,
	McpListNotesInputSchema,
	McpListNotesOutputSchema,
	McpListNotesToolSchema,
	McpMutationOutputToolSchema,
	McpPartialEditOutputToolSchema,
	McpQueryNotesInputSchema,
	McpQueryNotesOutputSchema,
	McpQueryNotesToolSchema,
	McpReadAttachmentInputSchema,
	McpReadAttachmentOutputSchema,
	McpReadAttachmentToolSchema,
	McpReadBaseInputSchema,
	McpReadBaseOutputSchema,
	McpReadBaseToolSchema,
	McpReadNoteInputSchema,
	McpReadNoteOutputSchema,
	McpReadNotesInputSchema,
	McpReadNotesOutputSchema,
	McpReadNotesToolSchema,
	McpReadNoteToolSchema,
	McpReadSectionInputSchema,
	McpReadSectionOutputSchema,
	McpReadSectionToolSchema,
	McpReplaceInNoteInputSchema,
	McpReplaceInNoteToolSchema,
	McpRestoreNoteInputSchema,
	McpRestoreNoteToolSchema,
	McpSearchNotesInputSchema,
	McpSearchNotesOutputSchema,
	McpSearchNotesToolSchema,
	McpSetTaskInputSchema,
	McpSetTaskToolSchema,
	type McpToolError,
	McpToolErrorSchema,
	McpUpdateBaseInputSchema,
	McpUpdateBaseToolSchema,
	McpUpdateNoteInputSchema,
	McpUpdateNoteToolSchema,
	McpUploadAttachmentInputSchema,
	McpUploadAttachmentOutputSchema,
	McpUploadAttachmentToolSchema,
	McpValidateBaseInputSchema,
	McpValidateBaseOutputSchema,
	McpValidateBaseToolSchema,
} from "@vaultwire/protocol";
import type { AdmissionByteReservation } from "@worker/application/admission-budget";
import { beginMcpAttachmentUpload } from "@worker/application/attachment-transfers";
import type { BlobContentStore } from "@worker/application/blobs";
import { FRONTMATTER_PREFIX_UNITS } from "@worker/application/markdown-sections";
import {
	isMcpImageContentType,
	listMcpAttachments,
	readMcpAttachment,
} from "@worker/application/mcp-attachments";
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
	replaceInMcpNote,
	restoreMcpNote,
	setTaskMcpNote,
	updateMcpNote,
	uploadMcpAttachment,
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
	queryMcpNotes,
	readMcpNote,
	readNotesMcp,
	readSectionMcpNote,
	searchMcpNotes,
} from "@worker/application/mcp-notes";
import { utf8Length } from "@worker/application/note-query";
import {
	BRAND_ICON_PNG_PATH,
	BRAND_ICON_SVG_PATH,
	BRAND_ICON_VERSION,
} from "@worker/transport/brand-assets";
import { logMcpSkillsUnavailable } from "@worker/transport/mcp-skills";

/**
 * General vault usage rules that every client gets in each `initialize` and `server/discover`
 * answer, in both protocol eras (spec section 8). They keep the server conventions (`Agents/`,
 * the daily log path, frontmatter minimum) and add the safe-use rules that the `vaultwire` skill
 * explains in full, including the folder-guide rule of OAB-101. The joined text stays at most
 * 2,048 characters, and a protocol test enforces that bound.
 */
const MCP_INSTRUCTIONS = [
	"Use Agents/ for agent notes and Agents/Log/YYYY-MM-DD.md for daily logs, unless the user names another folder.",
	"New notes need frontmatter with created and source fields.",
	"Search before you create a note.",
	"Read only the notes that the task needs. Prefer one read_notes batch to many parallel reads.",
	"Pass the exact ETag from read_note to update_note and append_under_heading.",
	"When a result has guide, read each guide in its chain in full with read_notes before you change notes there. Pass their guide_token values in guide_tokens. When guide.problems is not empty, do not write there, and tell the user that the owner must fix the guide.",
	"After a partial edit, check changes. Read the note again when changes is absent, replayed, superseded, or unclear, or when truncated lost a region. After other writes, read the note to verify.",
	"On precondition_failed, read the note again, merge your change with the current text, and retry. Never force a write over a newer revision.",
	"Always generate a fresh idempotency key for each append. Reuse that key only to retry the same append with the same text. Receipts last 30 days. A retry after receipt expiry can append the text again.",
	"When a write result fails output schema validation, the write can already be in the vault. Read the note before you retry, and keep the same key and arguments. Then ask the user to start a new session.",
	"Ask the user before you delete a note or move many notes.",
	"To recover a deleted or changed note, use get_history and then restore_note, with as_conflict_copy true when the note still exists.",
	"Use only the url that a tool returns. Never build a URL. When a result has no url, give the path.",
	"Check Base YAML with validate_base before create_base or update_base.",
	"When your client loads MCP skills, the vaultwire skill has the full workflows.",
].join(" ");

/** Default `serverInfo.title` when the deployment sets no valid `MCP_SERVER_TITLE`. */
const DEFAULT_MCP_SERVER_TITLE = "Vaultwire";

/** Default `serverInfo.description` when the deployment sets no valid `MCP_SERVER_DESCRIPTION`. */
const DEFAULT_MCP_SERVER_DESCRIPTION =
	"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.";

/** Longest accepted configured title, in UTF-16 code units after trimming. */
const MAX_MCP_SERVER_TITLE_LENGTH = 100;

/** Longest accepted configured description, in UTF-16 code units after trimming. */
const MAX_MCP_SERVER_DESCRIPTION_LENGTH = 500;

/** Optional deployment branding text read from trusted Worker configuration. */
export interface McpServerBranding {
	/** Raw `MCP_SERVER_TITLE` value, or undefined when unset. */
	title?: string;
	/** Raw `MCP_SERVER_DESCRIPTION` value, or undefined when unset. */
	description?: string;
}

/**
 * Return the trimmed configured text, or the fallback when the value is unset, blank, or too long.
 * An invalid value never fails the request, because branding must not block `/mcp`.
 * The value is never logged.
 */
function brandingText(
	value: string | undefined,
	fallback: string,
	maxLength: number,
): string {
	const trimmed = value?.trim();
	if (!trimmed || trimmed.length > maxLength) return fallback;
	return trimmed;
}

/** Title and description that a deployment shows in `serverInfo` and on the public home page. */
export interface EffectiveMcpBranding {
	/** Trimmed configured title, or the Vaultwire default. Never empty. */
	title: string;
	/** Trimmed configured description, or the Vaultwire default. Never empty. */
	description: string;
}

/**
 * Resolve the title and description that every public surface shows.
 * A configured value applies only when it is non-blank and within its length bound; otherwise the
 * default applies. The result is plain text and is not HTML-escaped.
 */
export function effectiveMcpBranding(
	branding: McpServerBranding = {},
): EffectiveMcpBranding {
	return {
		title: brandingText(
			branding.title,
			DEFAULT_MCP_SERVER_TITLE,
			MAX_MCP_SERVER_TITLE_LENGTH,
		),
		description: brandingText(
			branding.description,
			DEFAULT_MCP_SERVER_DESCRIPTION,
			MAX_MCP_SERVER_DESCRIPTION_LENGTH,
		),
	};
}

/**
 * First protocol revision that uses per-request `_meta` and `server/discover` instead of
 * `initialize`. Requests that claim it take the modern path in `mcp-http.ts`.
 */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";

/**
 * Return true when a protocol version belongs to the modern era (2026-07-28 or later).
 * Protocol versions are ISO dates, so string order is date order.
 */
function isModernProtocolVersion(protocolVersion: string): boolean {
	return protocolVersion >= MODERN_PROTOCOL_VERSION;
}

/**
 * Build the `McpServer` options for one negotiated protocol version.
 * A 2025-era server gets exactly the options it had before 2026-07-28 support, so its
 * `initialize` answer does not change. A modern server also lists 2026-07-28 in its
 * supported versions, which makes the SDK answer `server/discover`. It advertises
 * `tools.listChanged: false`, because the tool list is fixed for one deployment and
 * `/mcp` does not serve `subscriptions/listen`.
 */
function mcpServerOptions(protocolVersion: string): McpServerOptions {
	if (!isModernProtocolVersion(protocolVersion))
		return { instructions: MCP_INSTRUCTIONS };
	return {
		instructions: MCP_INSTRUCTIONS,
		capabilities: { tools: { listChanged: false } },
		supportedProtocolVersions: [
			...SUPPORTED_PROTOCOL_VERSIONS,
			MODERN_PROTOCOL_VERSION,
		],
	};
}

/** First protocol version whose `Implementation` defines `title`. */
const TITLE_PROTOCOL_VERSION = "2025-06-18";

/** First protocol version whose `Implementation` defines `description`, `websiteUrl`, and `icons`. */
const ICONS_PROTOCOL_VERSION = "2025-11-25";

/**
 * Build the `initialize` server identity for one negotiated protocol version.
 * `name` stays `vaultwire` and `version` stays `1.0.0` for existing connectors.
 * The identity includes only the fields that the negotiated version defines, so an older client never
 * sees an unknown field: `title` from 2025-06-18, and `description`, `websiteUrl`, and `icons` from
 * 2025-11-25. Protocol versions are ISO dates, so string order is date order. `title` and
 * `description` come from the optional deployment branding or the defaults. `websiteUrl` and
 * `icons` come only from the trusted configured public origin, never from the request Host.
 * Without that origin they are omitted. Each icon URL carries the `BRAND_ICON_VERSION` cache
 * version. Clients may ignore icons.
 */
export function mcpServerInfo(
	publicWorkerOrigin: string | undefined,
	branding: McpServerBranding = {},
	protocolVersion: string = LATEST_PROTOCOL_VERSION,
): Implementation {
	const identity: Implementation = {
		name: "vaultwire",
		version: "1.0.0",
	};
	if (protocolVersion < TITLE_PROTOCOL_VERSION) return identity;
	const { title, description } = effectiveMcpBranding(branding);
	if (protocolVersion < ICONS_PROTOCOL_VERSION) return { ...identity, title };
	const described = { ...identity, title, description };
	if (!publicWorkerOrigin) return described;
	return {
		...described,
		websiteUrl: publicWorkerOrigin,
		icons: [
			{
				src: `${publicWorkerOrigin}${BRAND_ICON_PNG_PATH}?v=${BRAND_ICON_VERSION}`,
				mimeType: "image/png",
				sizes: ["512x512"],
			},
			{
				src: `${publicWorkerOrigin}${BRAND_ICON_SVG_PATH}?v=${BRAND_ICON_VERSION}`,
				mimeType: "image/svg+xml",
				sizes: ["any"],
			},
		],
	};
}

/** One Worker scope policy for mutation dispatch and invalid-input refusals. */
const MCP_MUTATION_SCOPES = new Map<string, "vault:write" | "vault:delete">([
	["create_note", "vault:write"],
	["update_note", "vault:write"],
	["append_to_note", "vault:write"],
	["append_under_heading", "vault:write"],
	["replace_in_note", "vault:write"],
	["set_task", "vault:write"],
	["delete_note", "vault:delete"],
	["restore_note", "vault:write"],
	["create_base", "vault:write"],
	["update_base", "vault:write"],
	["delete_base", "vault:delete"],
	["upload_attachment", "vault:write"],
	["begin_attachment_upload", "vault:write"],
]);

/** Select the mutation scope before SDK argument validation can return a tool error. */
export function mcpMutationScope(name: unknown) {
	return typeof name === "string" ? MCP_MUTATION_SCOPES.get(name) : undefined;
}

/**
 * Build the text that repeats a failure for clients that show only `content`.
 * The first line is `<code>: <message>`; the rest is the `structuredContent` JSON without the
 * note `content` member, which can reach 1 MB and would double the response. When content was
 * present, `content_omitted: true` marks the omission. `structuredContent` keeps the full body.
 */
export function toolErrorText(structured: McpToolError) {
	const { content, ...rest } = structured;
	const summary =
		content === undefined ? rest : { ...rest, content_omitted: true };
	return `${structured.code}: ${structured.message}\n${JSON.stringify(summary)}`;
}

/** Longest logged client-supplied string, in Unicode code points after sanitizing. */
const MAX_LOGGED_CLIENT_TEXT = 80;

/**
 * Control, format, and line or paragraph separator characters.
 * They are removed from logged client text, so a client cannot forge log lines or hide text.
 */
const UNSAFE_LOG_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Return client-supplied text that is safe to log, or null.
 * Non-string values are null. The function removes unsafe characters, trims, and keeps at most
 * `MAX_LOGGED_CLIENT_TEXT` code points, so it never splits a surrogate pair. An empty result is null.
 */
function loggedClientText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const cleaned = value.replace(UNSAFE_LOG_CHARACTERS, "").trim();
	const capped = Array.from(cleaned)
		.slice(0, MAX_LOGGED_CLIENT_TEXT)
		.join("")
		.trim();
	return capped === "" ? null : capped;
}

/**
 * Structured `mcp_initialize` log record.
 * It holds only protocol versions and the client's self-reported name and version. It never holds
 * a token, grant ID, client ID, user ID, IP address, or vault data.
 */
export interface McpInitializeEvent {
	/** Fixed event name. */
	event: "mcp_initialize";
	/** Protocol version that the server answers with. */
	protocol_version: string;
	/** Sanitized version that the client requested, or null when absent or not a string. */
	requested_protocol_version: string | null;
	/** Sanitized `clientInfo.name`, or null when absent, not a string, or empty after sanitizing. */
	client_name: string | null;
	/** Sanitized `clientInfo.version`, or null when absent, not a string, or empty after sanitizing. */
	client_version: string | null;
}

/**
 * Build the log record for one `initialize` request from its untrusted `params`.
 * The function reads only `protocolVersion`, `clientInfo.name`, and `clientInfo.version` and
 * ignores every other field. It never throws for a malformed shape.
 */
export function mcpInitializeEvent(
	params: unknown,
	negotiatedProtocolVersion: string,
): McpInitializeEvent {
	const fields =
		typeof params === "object" && params !== null
			? (params as Record<string, unknown>)
			: {};
	const clientInfo =
		typeof fields.clientInfo === "object" && fields.clientInfo !== null
			? (fields.clientInfo as Record<string, unknown>)
			: {};
	return {
		event: "mcp_initialize",
		protocol_version: negotiatedProtocolVersion,
		requested_protocol_version: loggedClientText(fields.protocolVersion),
		client_name: loggedClientText(clientInfo.name),
		client_version: loggedClientText(clientInfo.version),
	};
}

/**
 * Write one `console.info` JSON line for an `initialize` request.
 * Operators use it to see which protocol version each client negotiates. See `mcpInitializeEvent`
 * for the fields and the sanitizing.
 */
export function logMcpInitialize(
	params: unknown,
	negotiatedProtocolVersion: string,
): void {
	console.info(
		JSON.stringify(mcpInitializeEvent(params, negotiatedProtocolVersion)),
	);
}

/**
 * Structured `mcp_discover` log record for one 2026-07-28 `server/discover` request.
 * It has the same fields and the same sanitizing as `McpInitializeEvent`. The client values
 * come from the per-request `_meta` envelope instead of the `initialize` parameters.
 */
export interface McpDiscoverEvent extends Omit<McpInitializeEvent, "event"> {
	/** Fixed event name. */
	event: "mcp_discover";
}

/**
 * Build the log record for one `server/discover` request from its untrusted `params`.
 * The function reads only the envelope keys for the protocol version and `clientInfo`
 * (`name` and `version`) in `params._meta`. It never throws for a malformed shape.
 */
export function mcpDiscoverEvent(
	params: unknown,
	negotiatedProtocolVersion: string,
): McpDiscoverEvent {
	const fields =
		typeof params === "object" && params !== null
			? (params as Record<string, unknown>)
			: {};
	const meta =
		typeof fields._meta === "object" && fields._meta !== null
			? (fields._meta as Record<string, unknown>)
			: {};
	const { event: _initialize, ...rest } = mcpInitializeEvent(
		{
			protocolVersion: meta[PROTOCOL_VERSION_META_KEY],
			clientInfo: meta[CLIENT_INFO_META_KEY],
		},
		negotiatedProtocolVersion,
	);
	return { event: "mcp_discover", ...rest };
}

/**
 * Write one `console.info` JSON line for a 2026-07-28 `server/discover` request.
 * Operators use it as the modern counterpart of `mcp_initialize`. See `mcpDiscoverEvent`.
 */
export function logMcpDiscover(
	params: unknown,
	negotiatedProtocolVersion: string,
): void {
	console.info(
		JSON.stringify(mcpDiscoverEvent(params, negotiatedProtocolVersion)),
	);
}

/**
 * Structured `mcp_write` log record for one write tool call.
 * It holds the tool name and the UTF-8 byte size of the JSON tool arguments only. It never holds a
 * path, note content, ETag, key, or identity (spec 4.2).
 */
export interface McpWriteEvent {
	/** Fixed event name. */
	event: "mcp_write";
	/** Write tool name from the server's fixed tool list. */
	tool: string;
	/** UTF-8 length of the JSON-serialized arguments; 0 when the call has no arguments. */
	input_bytes: number;
}

/** Build the `mcp_write` record from untrusted tool arguments without reading their members. */
export function mcpWriteEvent(tool: string, args: unknown): McpWriteEvent {
	const serialized = args === undefined ? "" : JSON.stringify(args);
	return {
		event: "mcp_write",
		tool,
		input_bytes: new TextEncoder().encode(serialized ?? "").byteLength,
	};
}

/**
 * Write one `console.info` JSON line for a write tool call that passed the scope check.
 * Operators use `input_bytes` to compare the argument size of full rewrites and partial edits.
 */
export function logMcpWrite(tool: string, args: unknown): void {
	console.info(JSON.stringify(mcpWriteEvent(tool, args)));
}

/**
 * Structured `mcp_query` log record for one successful `query_notes` or `read_notes` call.
 * It holds counts and the UTF-8 size of the structured result only. It never holds a path,
 * property name, value, ETag, or identity (spec 4.2).
 */
export type McpQueryEvent =
	| {
			/** Fixed event name. */
			event: "mcp_query";
			/** Query tool name. */
			tool: "query_notes";
			/** Markdown notes that the scan read. */
			scanned: number;
			/** Notes that passed every predicate, on all pages. */
			matched: number;
			/** Rows in the returned page. */
			rows: number;
			/** UTF-8 bytes of the JSON structured result. */
			output_bytes: number;
	  }
	| {
			/** Fixed event name. */
			event: "mcp_query";
			/** Batch read tool name. */
			tool: "read_notes";
			/** Requested items. */
			items: number;
			/** Distinct `read_note` reads that ran. */
			reads: number;
			/** Items with `ok: false`. */
			errors: number;
			/** UTF-8 bytes of the JSON structured result. */
			output_bytes: number;
	  };

/** Write one `console.info` JSON line for a successful structured query or batch read. */
export function logMcpQuery(event: McpQueryEvent): void {
	console.info(JSON.stringify(event));
}

/**
 * Return the UTF-8 byte length of the JSON form of a `query_notes` result. It counts the JSON
 * string without a second encoded copy. A page is bounded (262,144 row bytes plus URLs), so the
 * one JSON string is small. `read_notes` does not use this: it sums its known item sizes.
 */
function structuredBytes(structuredContent: unknown): number {
	return utf8Length(JSON.stringify(structuredContent));
}

/**
 * Write one structured warning for a tool error. It carries only the event name, code, and tool
 * name. It never carries a path, note content, or failure details (spec 4.2).
 */
export function logToolError(code: string, tool: string) {
	console.warn(JSON.stringify({ event: "mcp_tool_error", code, tool }));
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
		| { kind: "frontmatter_too_large" }
		| { kind: "internal_error" },
	epoch: string,
	tool: string,
	createOnly = false,
) {
	const body =
		failure.kind === "result_too_large"
			? {
					error: failure.kind,
					message: "Narrow the request to reduce the result size.",
				}
			: failure.kind === "frontmatter_too_large"
				? {
						error: failure.kind,
						message: `The frontmatter does not end in the first ${FRONTMATTER_PREFIX_UNITS.toLocaleString("en-US")} UTF-16 code units. Read the note without exclude_frontmatter.`,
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
	logToolError(structuredContent.code, tool);
	return {
		content: [
			{ type: "text" as const, text: toolErrorText(structuredContent) },
		],
		isError: true,
		structuredContent,
	};
}

/** The part of a canonical Zod input schema that input classification reads. */
interface McpInputSchema {
	/** Validate without throwing. Custom issues may carry a `failure` parameter. */
	safeParse(input: unknown):
		| { success: true }
		| {
				success: false;
				error: {
					issues: readonly { code: string; params?: Record<string, unknown> }[];
				};
		  };
}

/** Canonical input schema of each mutation tool whose invalid input can map to a public condition. */
const MCP_MUTATION_INPUT_SCHEMAS = new Map<string, McpInputSchema>([
	["create_base", McpCreateBaseInputSchema],
	["update_base", McpUpdateBaseInputSchema],
	["create_note", McpCreateNoteInputSchema],
	["update_note", McpUpdateNoteInputSchema],
	["append_to_note", McpAppendToNoteInputSchema],
	["append_under_heading", AppendUnderHeadingRequestSchema],
	["replace_in_note", McpReplaceInNoteInputSchema],
	["set_task", McpSetTaskInputSchema],
	["upload_attachment", McpUploadAttachmentInputSchema],
	["begin_attachment_upload", McpBeginAttachmentUploadInputSchema],
]);

/** Mutation tools whose input schema requires `idempotency_key`. A missing key is a 428 condition. */
const MCP_KEYED_MUTATIONS = new Set([
	"append_to_note",
	"append_under_heading",
	"replace_in_note",
	"set_task",
]);

/**
 * Partial-edit tools whose receipt can carry `replayed` and the bounded `changes` evidence.
 * Every other mutation tool keeps its strict receipt output.
 */
const MCP_PARTIAL_EDIT_TOOLS = new Set([
	"append_under_heading",
	"replace_in_note",
	"set_task",
]);

/** Return `count` with `noun`, adding `s` when the count is not one. */
function counted(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Build a partial-edit tool result. `structuredContent` holds the receipt, `replayed`, and
 * `changes`. The text copy holds the receipt JSON on its first line and one summary line, so
 * the change evidence never appears twice and the region text never appears in text.
 */
function partialEditResult(outcome: {
	epoch: string;
	etag: string;
	replayed?: true;
	changes?: EditChanges;
}) {
	const receipt = {
		epoch: outcome.epoch,
		etag: outcome.etag,
		...(outcome.replayed === true ? { replayed: true as const } : {}),
	};
	const changes = outcome.changes;
	let summary = "no change evidence: read the note to verify";
	if (outcome.replayed === true)
		summary = "replayed: no change evidence, read the note to verify";
	else if (changes !== undefined) {
		const regions = changes.reduce(
			(total, change) => total + change.regions.length,
			0,
		);
		const flags = [
			changes.some((change) => change.truncated) ? "truncated" : "",
			changes.some((change) => change.superseded) ? "superseded" : "",
		].filter(Boolean);
		summary = `changes: ${counted(changes.length, "edit")}, ${counted(regions, "region")} in structuredContent${flags.length > 0 ? ` (${flags.join(", ")})` : ""}`;
	}
	return {
		content: [
			{
				type: "text" as const,
				text: `${JSON.stringify(receipt)}\n${summary}`,
			},
		],
		structuredContent: {
			...receipt,
			...(changes === undefined ? {} : { changes }),
		},
	};
}

/** Size failures that a canonical input schema marks with `params.failure`, in check order. */
const MCP_INPUT_SIZE_FAILURES = ["text_too_large", "blob_too_large"] as const;

/** Classify canonical mutation validation failures that need a specific public condition. */
export function mutationInputFailure(
	name: unknown,
	input: unknown,
): FileFailure | undefined {
	const schema =
		typeof name === "string" ? MCP_MUTATION_INPUT_SCHEMAS.get(name) : undefined;
	if (!schema) return undefined;
	const parsed = schema.safeParse(input);
	if (parsed.success) return undefined;
	if (
		typeof name === "string" &&
		MCP_KEYED_MUTATIONS.has(name) &&
		(typeof input !== "object" ||
			input === null ||
			!("idempotency_key" in input))
	)
		return { kind: "idempotency_key_required" };
	const sizeFailure = MCP_INPUT_SIZE_FAILURES.find((kind) =>
		parsed.error.issues.some(
			(issue) => issue.code === "custom" && issue.params?.failure === kind,
		),
	);
	return sizeFailure === undefined ? undefined : { kind: sizeFailure };
}

/** Transfer read ownership before output and resolve failures with the current epoch. */
async function toolOutcome<T extends object>(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	outcome: McpReadOutcome<T>,
	reportBoundaryFailure: (kind: string) => void,
	adoptReadOwner: (owner: McpReadOwner) => void,
	tool: string,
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
	return toolFailure(outcome.failure, current.epoch, tool);
}

/** Skills extensions whose `attach` threw once. The isolate serves tools only with them. */
const failedSkillsExtensions = new WeakSet<SkillsExtension>();

/**
 * Build one MCP server and attach the optional skills extension before any tool registration.
 * The extension declares `resources` and `capabilities.extensions`, and serves `skills/list`,
 * `skills/get`, `resources/list`, `resources/read`, `resources/templates/list`, and
 * `resources/directory/read`. `resources.listChanged` is then false, because the skill list is
 * fixed for one deployment and `/mcp` does not serve `subscriptions/listen`.
 * Skills are optional, so this fails open: when `attach` or the capability update throws, it
 * writes one content-free `mcp_skills_unavailable` line, discards the partly changed server, and
 * returns a fresh server from `build` without skills. It remembers that extension for the isolate
 * life, so later requests skip it without a second log line.
 */
function mcpServerWithOptionalSkills(
	build: () => McpServer,
	skills: SkillsExtension | undefined,
): McpServer {
	const server = build();
	if (skills === undefined || failedSkillsExtensions.has(skills)) return server;
	try {
		skills.attach(server);
		server.server.registerCapabilities({ resources: { listChanged: false } });
		return server;
	} catch {
		failedSkillsExtensions.add(skills);
		logMcpSkillsUnavailable();
		return build();
	}
}

/**
 * Build the MCP server and transfer each read owner to response production.
 * `protocolVersion` selects the `serverInfo` fields and the server options. A modern version
 * (2026-07-28 or later) gives a server that answers `server/discover`. Omitted, it is the
 * latest 2025-era version.
 * `skills` is the optional SEP-2640 skills extension. It attaches only to a modern server,
 * because `capabilities.extensions` exists only in 2026-07-28, so a 2025-era server keeps
 * exactly its tool capabilities. When attached, it serves `skills/list`, `skills/get`,
 * `resources/list`, `resources/read`, `resources/templates/list`, and `resources/directory/read`
 * (see `mcpServerWithOptionalSkills`). Undefined, or an attach that throws, serves tools only.
 */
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
	branding?: McpServerBranding,
	protocolVersion?: string,
	skills?: SkillsExtension,
): McpServer {
	const negotiated = protocolVersion ?? LATEST_PROTOCOL_VERSION;
	const server = mcpServerWithOptionalSkills(
		() =>
			new McpServer(
				mcpServerInfo(publicWorkerOrigin, branding, protocolVersion),
				mcpServerOptions(negotiated),
			),
		isModernProtocolVersion(negotiated) ? skills : undefined,
	);
	const mutationGateway: McpMutationGateway = gateway;
	/** Transfer one mutation owner and encode its authorized receipt or failure. */
	const mutationResult = async (
		outcome: McpMutationOutcome,
		createOnly: boolean,
		tool: string,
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
			if (MCP_PARTIAL_EDIT_TOOLS.has(tool)) return partialEditResult(outcome);
			const structuredContent = {
				epoch: outcome.epoch,
				etag: outcome.etag,
				...outcome.attachment,
			};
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
		return toolFailure(outcome.failure, outcome.epoch, tool, createOnly);
	};
	/** Enforce the tool scope in Worker before calling the durable application path. */
	const mutationCall = async (
		name: string,
		run: () => Promise<McpMutationOutcome>,
		createOnly = false,
		noteInput?: unknown,
	) => {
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
				name,
			);
		}
		return mutationResult(await run(), createOnly, name);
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
				"Append UTF-8 text under the first matching heading at the supplied ETag. `heading` is the heading text without `#` markers; one leading marker such as `## ` is tolerated when no heading matches exactly. Only body headings count: leading YAML frontmatter is skipped and stays unchanged. Returns bounded changes evidence of the appended text in structuredContent; a replay returns replayed true and no changes. Reuse its key only to retry the same request.",
			inputSchema: fromJsonSchema(
				AppendUnderHeadingToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpPartialEditOutputToolSchema as JsonSchemaType,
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
		"replace_in_note",
		{
			description:
				"Replace exact text in a note at its exact current ETag without sending the whole note. Use old_string with new_string (set replace_all to change every match), or edits for an ordered list applied all or nothing. Matching is exact and case-sensitive; old_string must occur once unless replace_all is true. Returns bounded changes evidence (one entry per edit with match_count and final-note regions) in structuredContent; a replay returns replayed true and no changes. Use a fresh idempotency_key and reuse it only to retry the same request.",
			inputSchema: fromJsonSchema(McpReplaceInNoteToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpPartialEditOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"replace_in_note",
				() =>
					replaceInMcpNote(
						mutationGateway,
						identity,
						McpReplaceInNoteInputSchema.parse(input),
						responseProduction,
						admissionReservation,
					),
				false,
				input,
			),
	);
	server.registerTool(
		"set_task",
		{
			description:
				"Check or uncheck one Markdown task at its exact current ETag. Select it with task (the exact task text without the checkbox, done date, or block id) or block_id (without ^). done true writes [x] and a done date such as ✅ 2026-01-31; done false writes [ ] and removes the date. Pass date as the user's local YYYY-MM-DD when the local date matters; without it the server uses the UTC date. Returns bounded changes evidence of the final task line in structuredContent; a replay returns replayed true and no changes. Use a fresh idempotency_key and reuse it only to retry the same request.",
			inputSchema: fromJsonSchema(McpSetTaskToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpPartialEditOutputToolSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"set_task",
				() =>
					setTaskMcpNote(
						mutationGateway,
						identity,
						McpSetTaskInputSchema.parse(input),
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
			description:
				"Delete a note at its exact current ETag. Requires vault:delete.",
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
				"List live Markdown and Canvas notes. Results include an HTTPS open URL when the configured origin and path support the bridge. Set include_url to false to omit URLs. Optional glob matches the full path: * stays inside one folder, ** crosses folders, and ? is one character. It combines with prefix.",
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
					parsed.glob,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				"list_notes",
			);
		},
	);
	server.registerTool(
		"read_note",
		{
			description:
				"Read a note or a bounded UTF-16 fragment. Results include an HTTPS open URL when the configured origin and path support the bridge. Set include_url to false to omit the URL. Set exclude_frontmatter to true to read only the body; the result adds body_offset, and offset and length stay full-note offsets. Never build an update_note from body-only content.",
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
					true,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				"read_note",
			);
		},
	);
	server.registerTool(
		"read_section",
		{
			description:
				"Read one Markdown heading section of a note with its etag and UTF-16 range. heading is the heading text without # markers and must match one heading. include_subheadings (default true) keeps nested headings in the section. Use the etag with replace_in_note or set_task. Results include an HTTPS open URL when the configured origin and path support the bridge. Set include_url to false to omit the URL.",
			inputSchema: fromJsonSchema(McpReadSectionToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(
				McpReadSectionOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			const parsed: McpReadSectionInput =
				McpReadSectionInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await readSectionMcpNote(
					gateway,
					identity,
					parsed,
					store,
					signal,
					publicWorkerOrigin,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				"read_section",
			);
		},
	);
	server.registerTool(
		"search_notes",
		{
			description:
				"Search note content using literal substring semantics. query is one string or a list of up to 5; a list matches any of them and each hit has matched_query, the first term that a filter confirmed in the note. Without a filter, matched_query is always null because no term is confirmed; add whole_word, scope, or prefix to get it. Results include HTTPS open URLs when the configured origin and path support the bridge. Set include_url to false to omit URLs. Optional filters: prefix (one folder prefix or a list), whole_word (no letter, digit, or _ around the match, so 103 does not match inside an ID), scope (body skips YAML frontmatter, frontmatter searches only it), and include_heading (adds the nearest heading). Use whole_word true for a word, so ebook does not match Facebook. Use scope body to skip YAML frontmatter. With a filter, scan_limited true means more notes may match; narrow the prefix.",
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
					{
						prefix: parsed.prefix,
						whole_word: parsed.whole_word,
						scope: parsed.scope,
						include_heading: parsed.include_heading,
					},
				),
				reportBoundaryFailure,
				adoptReadOwner,
				"search_notes",
			);
		},
	);
	server.registerTool(
		"query_notes",
		{
			description:
				'Select Markdown notes by typed YAML frontmatter properties and return metadata and chosen properties, never note bodies. where holds up to 16 predicates combined with AND: {property or field (path, size, updated_at), op (eq, ne, in, exists, gt, gte, lt, lte), value}. Types are strict: the string "1" does not equal the number 1, and absent, null, and false differ. ne also matches an absent property. A list property matches eq and in when an element matches. properties projects up to 32 top-level names. sort takes up to 3 keys; the path breaks ties. prefix and glob work as in list_notes. Pass next_cursor as cursor for the next page. changed true means the vault changed since the first page, so a row can repeat or be missing; restart for one consistent set. errors lists notes with invalid frontmatter, which never match. coverage.scan_limited true means the scan stopped early; narrow prefix or glob. Rows include an HTTPS open URL unless include_url is false.',
			inputSchema: fromJsonSchema(McpQueryNotesToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpQueryNotesOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpQueryNotesInput = McpQueryNotesInputSchema.parse(input);
			const outcome = await queryMcpNotes(
				gateway,
				identity,
				parsed,
				signal,
				publicWorkerOrigin,
			);
			const result = await toolOutcome(
				gateway,
				identity,
				outcome,
				reportBoundaryFailure,
				adoptReadOwner,
				"query_notes",
			);
			if (outcome.ok)
				logMcpQuery({
					event: "mcp_query",
					tool: "query_notes",
					scanned: outcome.value.coverage.scanned,
					matched: outcome.value.coverage.matched,
					rows: outcome.value.rows.length,
					output_bytes: structuredBytes(result.structuredContent),
				});
			return result;
		},
	);
	server.registerTool(
		"read_notes",
		{
			description:
				"Read up to 25 notes in one call. Each item is {path, etag?, offset?, length?, exclude_frontmatter?} with the read_note rules, and the result keeps input order. A body-only item adds body_offset; never build an update_note from body-only content. An equal later item returns duplicate_of with the index of the first one. A failed item returns ok false with its code, such as not_found; other items still return. The serialized items stop at 3,500,000 bytes in total: the first item past that budget and all later items return batch_budget_exceeded, so read them in a new call. After an uncertain read or an overload, items that did not start return batch_stopped; retry them later. Items include an HTTPS open URL unless include_url is false.",
			inputSchema: fromJsonSchema(McpReadNotesToolSchema as JsonSchemaType),
			outputSchema: fromJsonSchema(McpReadNotesOutputSchema as JsonSchemaType),
		},
		async (input: unknown) => {
			const parsed: McpReadNotesInput = McpReadNotesInputSchema.parse(input);
			const outcome = await readNotesMcp(
				gateway,
				identity,
				parsed,
				store,
				signal,
				publicWorkerOrigin,
			);
			const result = await toolOutcome(
				gateway,
				identity,
				outcome,
				reportBoundaryFailure,
				adoptReadOwner,
				"read_notes",
			);
			if (outcome.ok)
				logMcpQuery({
					event: "mcp_query",
					tool: "read_notes",
					items: outcome.value.items.length,
					reads: outcome.reads ?? 0,
					errors: outcome.value.items.filter((item) => "ok" in item && !item.ok)
						.length,
					output_bytes: outcome.outputBytes ?? 0,
				});
			return result;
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
				"get_history",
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
				"list_bases",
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
				"read_base",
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
				"validate_base",
			);
		},
	);
	server.registerTool(
		"list_attachments",
		{
			description:
				"List live attachments: files that are not Markdown, Canvas, or Base, such as PDF or images. Each row has path, size, content_type, and etag. prefix and glob work as in list_notes. Rows include an HTTPS open URL unless include_url is false.",
			inputSchema: fromJsonSchema(
				McpListAttachmentsToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpListAttachmentsOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			const parsed: McpListAttachmentsInput =
				McpListAttachmentsInputSchema.parse(input);
			return toolOutcome(
				gateway,
				identity,
				await listMcpAttachments(
					gateway,
					identity,
					parsed,
					signal,
					publicWorkerOrigin,
				),
				reportBoundaryFailure,
				adoptReadOwner,
				"list_attachments",
			);
		},
	);
	server.registerTool(
		"read_attachment",
		{
			description:
				'Read one whole attachment as base64 in content_base64, with size and content_type. The limit is 1,000,000 bytes; a larger file returns result_too_large. A supplied etag must be current. PNG, JPEG, GIF, and WebP files also return an image content item. The result includes an HTTPS open URL unless include_url is false. With mode "url", the result has no bytes: download_url is a one-use HTTPS GET URL for the exact etag, for files up to 25,000,000 bytes, valid until expires_at (Unix milliseconds, 10 minutes).',
			inputSchema: fromJsonSchema(
				McpReadAttachmentToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpReadAttachmentOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			const parsed: McpReadAttachmentInput =
				McpReadAttachmentInputSchema.parse(input);
			const outcome = await readMcpAttachment(
				gateway,
				identity,
				parsed,
				store,
				signal,
				publicWorkerOrigin,
			);
			const result = await toolOutcome(
				gateway,
				identity,
				outcome,
				reportBoundaryFailure,
				adoptReadOwner,
				"read_attachment",
			);
			if (!outcome.ok) return result;
			const value = outcome.value;
			if (!("content_base64" in value))
				return {
					...result,
					content: [
						{
							type: "text" as const,
							text: JSON.stringify(result.structuredContent),
						},
					],
				};
			if (!isMcpImageContentType(value.content_type)) return result;
			return {
				...result,
				content: [
					{
						type: "image" as const,
						data: value.content_base64,
						mimeType: value.content_type,
					},
				],
			};
		},
	);
	server.registerTool(
		"upload_attachment",
		{
			description:
				"Create one attachment, such as a PDF or an image, only at an absent path and current epoch. Send the bytes as standard base64 in content_base64. The limit is 1,000,000 decoded bytes. The path must not end with .md, .canvas, or .base. An optional sha256 must match the bytes. Returns epoch, etag, size, and hash.",
			inputSchema: fromJsonSchema(
				McpUploadAttachmentToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpUploadAttachmentOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) =>
			mutationCall(
				"upload_attachment",
				() =>
					uploadMcpAttachment(
						mutationGateway,
						store,
						identity,
						McpUploadAttachmentInputSchema.parse(input),
						responseProduction,
						signal ?? new AbortController().signal,
						admissionReservation,
					),
				true,
				input,
			),
	);
	server.registerTool(
		"begin_attachment_upload",
		{
			description:
				"Get a signed one-use URL to upload one attachment of up to 25,000,000 bytes, only at an absent path and current epoch. Give sha256 (lowercase hex) and size (bytes) of the file. Then send the raw bytes once with an HTTP PUT to upload_url with the returned headers, before expires_at (Unix milliseconds, 10 minutes). The PUT returns the etag. Pass guide_tokens as for the other writes; the PUT fails if a guide changes. The path must not end with .md, .canvas, or .base.",
			inputSchema: fromJsonSchema(
				McpBeginAttachmentUploadToolSchema as JsonSchemaType,
			),
			outputSchema: fromJsonSchema(
				McpBeginAttachmentUploadOutputSchema as JsonSchemaType,
			),
		},
		async (input: unknown) => {
			resolveResponseProduction();
			if (!identity.scopes.includes("vault:write")) {
				reportBoundaryFailure("forbidden_scope");
				throw new Error("forbidden_scope");
			}
			const outcome = await beginMcpAttachmentUpload(
				gateway,
				identity,
				McpBeginAttachmentUploadInputSchema.parse(input),
				publicWorkerOrigin,
			);
			if (outcome.ok)
				return {
					content: [
						{ type: "text" as const, text: JSON.stringify(outcome.value) },
					],
					structuredContent: outcome.value,
				};
			if (
				outcome.failure.kind === "forbidden_scope" ||
				outcome.failure.kind === "revoked" ||
				outcome.epoch === undefined
			) {
				reportBoundaryFailure(outcome.failure.kind);
				throw new Error(outcome.failure.kind);
			}
			return toolFailure(
				outcome.failure,
				outcome.epoch,
				"begin_attachment_upload",
				true,
			);
		},
	);
	return server;
}
