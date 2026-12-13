import {
	classifyInboundRequest,
	createMcpHandler,
	type Implementation,
	INVALID_PARAMS,
	isCallToolResult,
	isJSONRPCErrorResponse,
	isJSONRPCNotification,
	isJSONRPCRequest,
	isJSONRPCResultResponse,
	type JSONRPCMessage,
	LATEST_PROTOCOL_VERSION,
	type McpServer,
	METHOD_NOT_FOUND,
	PROTOCOL_VERSION_META_KEY,
	SERVER_INFO_META_KEY,
	SUPPORTED_PROTOCOL_VERSIONS,
	type Transport,
} from "@modelcontextprotocol/server";
import type { AuthorizationContext } from "@vaultwire/protocol";
import {
	encodeFileFailure,
	type FileFailure,
	McpToolErrorSchema,
} from "@vaultwire/protocol";
import {
	acquireMcpAdmission,
	MCP_ENVELOPE_BYTE_LIMIT,
	mcpAdmissionBytes,
} from "@worker/application/admission-budget";
import type { BlobContentStore } from "@worker/application/blobs";
import { sweepExpiredBodySlots } from "@worker/application/body-budget";
import type {
	McpNotesGateway,
	McpReadOwner,
} from "@worker/application/mcp-notes";
import { currentMcpEpoch } from "@worker/application/mcp-notes";
import {
	type ReadSlotLease,
	readSlotRetryAfterSeconds,
	sweepExpiredReadSlots,
	tryAcquireReadSlot,
	waitForReadSlotWork,
} from "@worker/application/read-budget";
import { settleReadAdmission } from "@worker/application/reads";
import { VaultOverloaded } from "@worker/application/vault-overload";
import type { Env } from "@worker/env";
import {
	createMcpServer,
	logMcpDiscover,
	logMcpInitialize,
	logMcpWrite,
	logToolError,
	MODERN_PROTOCOL_VERSION,
	mcpMutationScope,
	mcpServerInfo,
	mutationInputFailure,
	toolErrorText,
} from "@worker/transport/mcp";
import {
	type SkillsResolver,
	vaultwireSkills,
} from "@worker/transport/mcp-skills";
import {
	encodeJsonChunks,
	jsonReadSource,
	ownedReadResponse,
} from "@worker/transport/read-response";

/** Maximum wire bytes accepted for one MCP envelope. */
const MCP_BODY_LIMIT = MCP_ENVELOPE_BYTE_LIMIT;
/** Limit nesting before the SDK sees a materialized JSON value. */
const MCP_MAX_DEPTH = 64;
/** Bound all container separators and string tokens in the decoded envelope. */
const MCP_MAX_STRUCTURAL_TOKENS = 65_536;
/** Bound comma separators within one individual container. */
const MCP_MAX_CONTAINER_ITEMS = 16_384;
/** Return a checked wire upper bound before body demand. */
function checkedEnvelopeWireBound(request: Request): number | undefined {
	const declared = request.headers.get("content-length");
	if (declared === null) return MCP_BODY_LIMIT;
	if (!/^\d+$/.test(declared)) return undefined;
	const length = Number(declared);
	return Number.isSafeInteger(length) && length <= MCP_BODY_LIMIT
		? length
		: undefined;
}

/** Read a bounded request body before JSON parsing. */
async function readEnvelope(request: Request): Promise<string> {
	const bodyLimit = checkedEnvelopeWireBound(request);
	if (bodyLimit === undefined)
		throw new RangeError("MCP request exceeds its byte limit");
	const reader = request.body?.getReader();
	if (!reader) throw new SyntaxError("MCP request body is empty");
	const bytes = new Uint8Array(bodyLimit);
	let total = 0;
	let completed = false;
	let cancellation: Promise<void> | undefined;
	/** Keep the first native cancellation promise until physical body cleanup settles. */
	const cancelEnvelope = () => {
		cancellation ??= reader.cancel(request.signal.reason);
		void cancellation.catch(() => undefined);
	};
	if (request.signal.aborted) cancelEnvelope();
	else request.signal.addEventListener("abort", cancelEnvelope, { once: true });
	try {
		for (;;) {
			if (request.signal.aborted)
				throw new DOMException("Request aborted", "AbortError");
			const item = await reader.read();
			if (request.signal.aborted)
				throw new DOMException("Request aborted", "AbortError");
			if (item.done) {
				completed = true;
				break;
			}
			if (total + item.value.byteLength > bodyLimit)
				throw new RangeError("MCP request exceeds its byte limit");
			bytes.set(item.value, total);
			total += item.value.byteLength;
		}
	} finally {
		request.signal.removeEventListener("abort", cancelEnvelope);
		if (!completed) {
			cancelEnvelope();
			await cancellation?.catch(() => undefined);
		}
		reader.releaseLock();
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(
			bytes.subarray(0, total),
		);
	} catch {
		throw new SyntaxError("MCP request body is not valid UTF-8");
	}
}

/** Scan JSON delimiters and string tokens before JSON.parse can build a full object tree. */
function checkEnvelopeStructure(source: string): void {
	const containerCommas = new Uint32Array(MCP_MAX_DEPTH);
	let depth = 0;
	let containers = 0;
	let separators = 0;
	let strings = 0;
	for (let index = 0; index < source.length; index += 1) {
		const character = source[index];
		if (character === '"') {
			strings += 1;
			if (strings > MCP_MAX_STRUCTURAL_TOKENS)
				throw new RangeError("MCP request exceeds structural complexity limit");
			for (index += 1; index < source.length; index += 1) {
				if (source[index] === "\\") {
					index += 1;
					continue;
				}
				if (source[index] === '"') break;
			}
			continue;
		}
		if (character === "{" || character === "[") {
			depth += 1;
			containers += 1;
			if (depth > MCP_MAX_DEPTH || containers > MCP_MAX_STRUCTURAL_TOKENS)
				throw new RangeError("MCP request exceeds structural complexity limit");
			containerCommas[depth - 1] = 0;
			continue;
		}
		if (character === "}" || character === "]") {
			depth = Math.max(0, depth - 1);
			continue;
		}
		if (character === ",") {
			separators += 1;
			if (separators > MCP_MAX_STRUCTURAL_TOKENS)
				throw new RangeError("MCP request exceeds structural complexity limit");
			if (depth > 0) {
				containerCommas[depth - 1] += 1;
				if (containerCommas[depth - 1] >= MCP_MAX_CONTAINER_ITEMS)
					throw new RangeError(
						"MCP request exceeds structural complexity limit",
					);
			}
		}
	}
}

/** Provide a no-op owner for SDK failures without an application admission. */
const EMPTY_MCP_READ_OWNER = { finish: async () => ({ ok: true as const }) };

/** Keep envelope bytes through durable response cleanup without changing uncertain admission deadlines. */
function mcpResponseOwner(
	owner: McpReadOwner | undefined,
	release: () => void,
) {
	return {
		/** Release the envelope only after the response owner settles. */
		async finish(completion: Parameters<McpReadOwner["finish"]>[0]) {
			try {
				return await (owner ?? EMPTY_MCP_READ_OWNER).finish(completion);
			} finally {
				release();
			}
		},
	};
}

/**
 * Keep the read owner and local slots through JSON production and cancellation.
 * The response is never cached or transformed, so a deadline error reaches the client as a failure.
 */
function encodedResponse(
	message: JSONRPCMessage,
	release: () => void,
	signal: AbortSignal,
	owner?: McpReadOwner,
	status = 200,
	deadlineLease?: ReadSlotLease,
): Response {
	return ownedReadResponse(
		jsonReadSource(
			encodeJsonChunks(message),
			() => owner?.cancel() ?? Promise.resolve(),
		),
		mcpResponseOwner(owner, release),
		() => deadlineLease?.(),
		{
			status,
			headers: {
				"content-type": "application/json",
				// no-transform stops edge compression from ending an errored body as a short 200.
				"cache-control": "no-store, no-transform",
			},
		},
		signal,
		undefined,
		deadlineLease,
	);
}

/**
 * Tell SDK argument validation apart from thrown handler errors. Both reach the wire as an
 * `isError` result without `structuredContent`; only validation text starts with this prefix.
 */
function isSdkInputValidationError(message: JSONRPCMessage): boolean {
	if (!isJSONRPCResultResponse(message) || !isCallToolResult(message.result))
		return false;
	const [block] = message.result.content;
	return (
		block?.type === "text" && block.text.startsWith("Input validation error")
	);
}

/**
 * Add the authorized epoch and preserve missing-key failures across SDK argument validation.
 * `modernServerInfo` is set only for a 2026-07-28 exchange. The rewritten result then keeps the
 * `resultType` and `_meta` members that the 2026-07-28 wire needs, and gets
 * `resultType: "complete"` and the server identity when the SDK answer was an error response.
 * A 2025-era rewrite has the same members as before 2026-07-28 support.
 */
function withAuthorizedEpoch(
	message: JSONRPCMessage,
	epoch: string,
	tool: string,
	inputFailure?: FileFailure,
	modernServerInfo?: Implementation,
): JSONRPCMessage {
	if (isJSONRPCErrorResponse(message)) {
		if (
			inputFailure?.kind !== "idempotency_key_required" ||
			message.error.code !== INVALID_PARAMS
		)
			return message;
	} else if (
		!isJSONRPCResultResponse(message) ||
		!isCallToolResult(message.result) ||
		!message.result.isError ||
		message.result.structuredContent !== undefined
	)
		return message;
	if (message.id === undefined || message.id === null) return message;
	const structuredContent = McpToolErrorSchema.parse({
		epoch,
		code: inputFailure?.kind ?? "invalid_request",
		message: "Tool input failed canonical schema validation.",
	});
	if (inputFailure !== undefined || isSdkInputValidationError(message))
		logToolError(structuredContent.code, tool);
	const sdkMeta = isJSONRPCResultResponse(message)
		? message.result._meta
		: undefined;
	return {
		jsonrpc: "2.0",
		id: message.id,
		result: {
			...(modernServerInfo === undefined ? {} : { resultType: "complete" }),
			content: [{ type: "text", text: toolErrorText(structuredContent) }],
			isError: true,
			structuredContent,
			...(modernServerInfo === undefined
				? {}
				: {
						_meta: sdkMeta ?? { [SERVER_INFO_META_KEY]: modernServerInfo },
					}),
		},
	};
}

/** Minimal per-request SDK transport with stateless JSON response delivery. */
class McpJsonTransport implements Transport {
	onclose?: () => void;
	onerror?: (error: Error) => void;
	onmessage?: (message: JSONRPCMessage) => void;
	private resolveMessage?: (message: JSONRPCMessage) => void;
	private pending: Promise<JSONRPCMessage | null> | undefined;

	/** Keep the checked epoch for SDK validation errors before tool callbacks. */
	constructor(
		private readonly epoch: string,
		private readonly tool: string,
		private readonly inputFailure?: FileFailure,
	) {}

	/** Start this single-request transport. */
	async start(): Promise<void> {}

	/** Deliver an SDK response through the owning HTTP response stream. */
	async send(message: JSONRPCMessage): Promise<void> {
		this.resolveMessage?.(
			withAuthorizedEpoch(message, this.epoch, this.tool, this.inputFailure),
		);
	}

	/** Close this stateless request transport. */
	async close(): Promise<void> {
		this.onclose?.();
	}

	/** Dispatch one parsed envelope through MCP SDK semantics and wait for its response. */
	async receive(message: JSONRPCMessage): Promise<JSONRPCMessage | null> {
		if ("method" in message && !("id" in message)) {
			this.onmessage?.(message);
			return null;
		}
		this.pending = new Promise((resolve) => {
			this.resolveMessage = resolve;
		});
		this.onmessage?.(message);
		return this.pending;
	}
}

/**
 * Return true when the message carries the 2026-07-28 per-request envelope claim, that is a
 * protocol version key in `params._meta`. A message without it is 2025-era traffic, so an
 * unknown `MCP-Protocol-Version` header on it keeps the earlier
 * `400 {"error":"unsupported_protocol_version"}` answer.
 */
function claimsModernEnvelope(message: JSONRPCMessage): boolean {
	if (!("params" in message)) return false;
	const meta: unknown = message.params?._meta;
	return (
		typeof meta === "object" &&
		meta !== null &&
		PROTOCOL_VERSION_META_KEY in meta
	);
}

/**
 * The SDK answer to one exchange in either era: the JSON-RPC message, or null for `202`.
 * The 2025-era transport always reports status 200. The 2026-07-28 path reports the SDK status.
 */
interface ModernExchange {
	/** Rewritten JSON-RPC response, or null when the SDK accepted a notification. */
	message: JSONRPCMessage | null;
	/** HTTP status that the SDK chose, for example 400 for -32020 or 404 for -32601. */
	status: number;
}

/**
 * Serve one 2026-07-28 message through the public SDK entry point.
 * `createMcpHandler` binds the server to the claimed revision and checks the `Mcp-Method`
 * and `Mcp-Name` headers (-32020), the revision (-32022), and unknown methods (404, -32601).
 * The handler answers this one request only, so it holds no state between requests. The
 * body is already read, so the SDK gets the parsed message and never reads the request body.
 * A JSON answer gets the same epoch rewrite as the 2025-era transport. Any other answer
 * throws, and the caller turns it into `500 internal_error`.
 */
async function serveModernExchange(
	server: McpServer,
	request: Request,
	message: JSONRPCMessage,
	epoch: string,
	tool: string,
	inputFailure: FileFailure | undefined,
	serverInfo: Implementation,
): Promise<ModernExchange> {
	const handler = createMcpHandler(() => server, { legacy: "reject" });
	const response = await handler.fetch(request, { parsedBody: message });
	if (response.status === 202) {
		await response.body?.cancel();
		return { message: null, status: 202 };
	}
	const contentType = (response.headers.get("content-type") ?? "")
		.split(";", 1)[0]
		.trim()
		.toLowerCase();
	if (contentType !== "application/json") {
		await response.body?.cancel();
		throw new Error("MCP SDK answered without a JSON body");
	}
	const answer: unknown = JSON.parse(await response.text());
	if (!isJSONRPCResultResponse(answer) && !isJSONRPCErrorResponse(answer))
		throw new Error("MCP SDK answered without a JSON-RPC response");
	return {
		message: withAuthorizedEpoch(answer, epoch, tool, inputFailure, serverInfo),
		status: response.status,
	};
}

/**
 * RFC 9728 metadata path of the `<origin>/mcp` protected resource. The well-known prefix
 * comes first and the resource path follows it. Keep it equal to the resource that
 * `infrastructure/auth/oauth.ts` declares for `/mcp`.
 */
const MCP_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

/**
 * Build no-store headers and an optional OAuth resource challenge.
 * The challenge names the `/mcp` resource metadata, never the origin resource used by `/v1`.
 */
function httpFailureHeaders(
	challenge: boolean,
	serviceOrigin?: string,
): Headers {
	const headers = new Headers({ "cache-control": "no-store" });
	if (challenge && serviceOrigin)
		headers.set(
			"www-authenticate",
			`Bearer resource_metadata="${serviceOrigin}${MCP_RESOURCE_METADATA_PATH}"`,
		);
	return headers;
}

/** Return one eager HTTP failure before read ownership starts. */
function httpFailure(
	status: number,
	code: string,
	challenge = false,
	serviceOrigin?: string,
): Response {
	return Response.json(
		{ error: code },
		{
			status,
			headers: httpFailureHeaders(challenge, serviceOrigin),
		},
	);
}

/** Keep an acquired read slot and durable owner through a bounded HTTP error body. */
function ownedHttpFailure(
	status: number,
	code: string,
	release: () => void,
	signal: AbortSignal,
	challenge = false,
	serviceOrigin?: string,
	owner?: McpReadOwner,
	deadlineLease?: ReadSlotLease,
): Response {
	return ownedReadResponse(
		jsonReadSource(
			encodeJsonChunks({ error: code }),
			() => owner?.cancel() ?? Promise.resolve(),
		),
		mcpResponseOwner(owner, release),
		() => deadlineLease?.(),
		{
			status,
			headers: httpFailureHeaders(challenge, serviceOrigin),
		},
		signal,
		undefined,
		deadlineLease,
	);
}

/**
 * Predict the protocol version that the SDK negotiates for this request.
 * For `initialize`, the SDK keeps a supported requested version and otherwise answers with the
 * latest version. Other requests carry the version in the `MCP-Protocol-Version` header, which
 * the caller has already checked. Without either value, the result is the latest version.
 * Only `initialize` sends `serverInfo`, so this value gates the branding fields.
 */
function negotiatedProtocolVersion(
	message: JSONRPCMessage,
	headerVersion: string | null,
): string {
	if ("method" in message && message.method === "initialize") {
		const requested = message.params?.protocolVersion;
		return typeof requested === "string" &&
			SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
			? requested
			: LATEST_PROTOCOL_VERSION;
	}
	return headerVersion ?? LATEST_PROTOCOL_VERSION;
}

/**
 * Handle one authenticated stateless Streamable HTTP MCP request.
 * `resolveSkills` supplies the optional skills extension for a 2026-07-28 server. Production
 * uses the isolate-cached bundled catalog. Tests inject a catalog that does not load. A
 * missing extension serves tools only. Skills requests pass the same gates as tools.
 */
export async function handleMcpHttp(
	request: Request,
	env: Env,
	resolveIdentity: (request: Request) => Promise<AuthorizationContext | null>,
	resolveGateway: (env: Env, request: Request) => McpNotesGateway,
	resolveBlobs: (env: Env) => BlobContentStore,
	resolveSkills: SkillsResolver = vaultwireSkills,
): Promise<Response> {
	if (request.method === "GET" || request.method === "DELETE")
		return new Response(null, { status: 405, headers: { allow: "POST" } });
	if (request.method !== "POST")
		return new Response(null, { status: 405, headers: { allow: "POST" } });
	const origin = request.headers.get("origin");
	if (origin !== null && origin !== env.SERVICE_ORIGIN)
		return httpFailure(403, "invalid_origin");
	const contentType = (request.headers.get("content-type") ?? "")
		.split(";", 1)[0]
		.trim()
		.toLowerCase();
	if (contentType !== "application/json")
		return httpFailure(415, "unsupported_media_type");
	const accept = (request.headers.get("accept") ?? "").toLowerCase();
	if (
		!accept.includes("application/json") ||
		!accept.includes("text/event-stream")
	)
		return httpFailure(406, "not_acceptable");
	const identity = await resolveIdentity(request);
	if (identity === null)
		return httpFailure(401, "unauthorized", true, env.SERVICE_ORIGIN);
	if (
		!identity.scopes.some((scope) =>
			["vault:read", "vault:write", "vault:delete"].includes(scope),
		)
	)
		return httpFailure(403, "forbidden_scope", true, env.SERVICE_ORIGIN);
	const checkedWireBound = checkedEnvelopeWireBound(request);
	if (checkedWireBound === undefined)
		return httpFailure(413, "request_too_large");
	sweepExpiredReadSlots();
	sweepExpiredBodySlots();
	const admission = await acquireMcpAdmission(
		mcpAdmissionBytes(checkedWireBound),
		request.signal,
	);
	if (admission.kind === "refused")
		return new Response(null, {
			status: 429,
			headers: { "retry-after": String(admission.retryAfterSeconds) },
		});
	const admissionReservation = admission.reservation;
	let releaseRead: ReadSlotLease | undefined;
	let deadlineLease: ReadSlotLease | undefined;
	/** Release every isolate slot acquired by this tool request. */
	const release = () => {
		releaseRead?.();
		releaseRead = undefined;
		admissionReservation.release();
	};
	let readOwner: McpReadOwner | undefined;
	let closeServer: (() => Promise<void>) | undefined;
	try {
		const gateway = resolveGateway(env, request);
		const epoch = await currentMcpEpoch(gateway, identity);
		if (!epoch.ok)
			return ownedHttpFailure(
				epoch.failure.kind === "revoked" ? 401 : 403,
				epoch.failure.kind,
				release,
				request.signal,
				epoch.failure.kind !== "revoked",
				env.SERVICE_ORIGIN,
			);
		const protocolVersion = request.headers.get("mcp-protocol-version");
		const body = await readEnvelope(request);
		checkEnvelopeStructure(body);
		const parsedMessage: unknown = JSON.parse(body);
		if (
			!isJSONRPCRequest(parsedMessage) &&
			!isJSONRPCNotification(parsedMessage)
		)
			return ownedHttpFailure(400, "invalid_request", release, request.signal);
		const message: JSONRPCMessage = parsedMessage;
		if (
			protocolVersion !== null &&
			!SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersion) &&
			protocolVersion !== MODERN_PROTOCOL_VERSION &&
			!claimsModernEnvelope(message)
		)
			return ownedHttpFailure(
				400,
				"unsupported_protocol_version",
				release,
				request.signal,
			);
		// A request without the per-request `_meta` claim is 2025-era traffic and keeps the
		// earlier behavior. A claim selects the 2026-07-28 path or an SDK ladder refusal.
		const route = classifyInboundRequest({
			httpMethod: "POST",
			protocolVersionHeader: protocolVersion ?? undefined,
			mcpMethodHeader: request.headers.get("mcp-method") ?? undefined,
			mcpNameHeader: request.headers.get("mcp-name") ?? undefined,
			body: message,
		});
		if (route.kind === "reject")
			return encodedResponse(
				{
					jsonrpc: "2.0",
					id: isJSONRPCRequest(message) ? message.id : undefined,
					error: {
						code: route.code,
						message: route.message,
						...(route.data === undefined ? {} : { data: route.data }),
					},
				},
				release,
				request.signal,
				undefined,
				route.httpStatus,
			);
		// The route kind selects the era. A modern route without a revision still takes the
		// SDK path, which refuses it with -32022.
		const modernRevision =
			route.kind === "modern"
				? (route.classification.revision ?? MODERN_PROTOCOL_VERSION)
				: undefined;
		if (route.kind === "modern" && message.method === "subscriptions/listen")
			return encodedResponse(
				{
					jsonrpc: "2.0",
					id: isJSONRPCRequest(message) ? message.id : undefined,
					error: { code: METHOD_NOT_FOUND, message: "Method not found" },
				},
				release,
				request.signal,
				undefined,
				404,
			);
		const callName =
			"method" in message && message.method === "tools/call"
				? message.params?.name
				: undefined;
		const mutationScope = mcpMutationScope(callName);
		if (mutationScope !== undefined && !identity.scopes.includes(mutationScope))
			return ownedHttpFailure(
				403,
				"forbidden_scope",
				release,
				request.signal,
				true,
				env.SERVICE_ORIGIN,
			);
		if (mutationScope !== undefined && typeof callName === "string")
			logMcpWrite(callName, message.params?.arguments);
		const readTools = new Set([
			"list_notes",
			"read_note",
			"read_section",
			"search_notes",
			"query_notes",
			"read_notes",
			"get_history",
			"list_bases",
			"read_base",
			"validate_base",
			"list_attachments",
			"read_attachment",
		]);
		if (typeof callName === "string" && readTools.has(callName)) {
			if (!identity.scopes.includes("vault:read")) {
				release();
				return httpFailure(403, "forbidden_scope", true, env.SERVICE_ORIGIN);
			}
			releaseRead = tryAcquireReadSlot("mcp", "mcp", admissionReservation);
			deadlineLease = releaseRead;
			if (!releaseRead) {
				admissionReservation.release();
				return new Response(null, {
					status: 429,
					headers: { "retry-after": String(readSlotRetryAfterSeconds("mcp")) },
				});
			}
		}
		let boundaryFailure: string | undefined;
		/** Resolve mutation body-slot ownership after its response owner settles. */
		let resolveResponseProduction: () => void = () => {};
		const responseProduction = new Promise<void>((resolve) => {
			resolveResponseProduction = resolve;
		});
		const negotiatedVersion =
			modernRevision ?? negotiatedProtocolVersion(message, protocolVersion);
		if (modernRevision === undefined && message.method === "initialize")
			logMcpInitialize(message.params, negotiatedVersion);
		const branding = {
			title: env.MCP_SERVER_TITLE,
			description: env.MCP_SERVER_DESCRIPTION,
		};
		// The catalog loads once per isolate and never rejects. A 2025-era server gets no skills.
		const skills =
			modernRevision === undefined ? undefined : await resolveSkills();
		const server = createMcpServer(
			identity,
			gateway,
			resolveBlobs(env),
			(owner: McpReadOwner) => {
				readOwner = owner;
			},
			responseProduction,
			resolveResponseProduction,
			request.signal,
			(kind: string) => {
				boundaryFailure = kind;
			},
			admissionReservation,
			env.SERVICE_ORIGIN,
			branding,
			negotiatedVersion,
			skills,
		);
		const inputFailure = mutationInputFailure(
			callName,
			message.params?.arguments,
		);
		const toolName = typeof callName === "string" ? callName : "unknown";
		closeServer = () => server.close();
		const processing: Promise<ModernExchange> =
			modernRevision === undefined
				? (async () => {
						const transport = new McpJsonTransport(
							epoch.epoch,
							toolName,
							inputFailure,
						);
						await server.connect(transport);
						return { message: await transport.receive(message), status: 200 };
					})()
				: serveModernExchange(
						server,
						request,
						message,
						epoch.epoch,
						toolName,
						inputFailure,
						mcpServerInfo(env.SERVICE_ORIGIN, branding, modernRevision),
					);
		const processed = deadlineLease
			? await waitForReadSlotWork(deadlineLease, processing)
			: { kind: "completed" as const, value: await processing };
		if (processed.kind === "expired") {
			/** Keep envelope bytes until late dispatch, source cancellation, and server closure settle. */
			const discard = async () => {
				try {
					await server.close();
					await readOwner?.cancel();
					const owner = readOwner;
					if (owner) await settleReadAdmission(() => owner.finish("uncertain"));
				} finally {
					release();
					deadlineLease?.complete();
				}
			};
			void processing.then(discard, discard).catch(() => undefined);
			return httpFailure(500, "internal_error", false, env.SERVICE_ORIGIN);
		}
		const { message: response, status: sdkStatus } = processed.value;
		// Log only a discover that the SDK answered, so a refused probe never reports a
		// protocol version that was not negotiated.
		if (
			modernRevision !== undefined &&
			message.method === "server/discover" &&
			sdkStatus === 200 &&
			response !== null &&
			isJSONRPCResultResponse(response)
		)
			logMcpDiscover(message.params, negotiatedVersion);
		if (readOwner?.sourceComplete) {
			releaseRead?.();
			releaseRead = undefined;
		}
		if (boundaryFailure !== undefined) {
			await server.close();
			return ownedHttpFailure(
				boundaryFailure === "revoked" ? 401 : 403,
				boundaryFailure,
				release,
				request.signal,
				boundaryFailure !== "revoked",
				env.SERVICE_ORIGIN,
				readOwner,
				deadlineLease,
			);
		}
		if (response === null) {
			await server.close();
			release();
			deadlineLease?.complete();
			return new Response(null, {
				status: 202,
				headers: { "cache-control": "no-store" },
			});
		}
		await server.close();
		return encodedResponse(
			response,
			release,
			request.signal,
			readOwner,
			// The missing-key status applies to the rewritten tool result only. An SDK refusal
			// such as -32020 keeps the status that the SDK chose.
			inputFailure?.kind === "idempotency_key_required" &&
				sdkStatus === 200 &&
				isJSONRPCResultResponse(response)
				? encodeFileFailure(inputFailure).status
				: sdkStatus,
			deadlineLease,
		);
	} catch (error) {
		await closeServer?.().catch(() => undefined);
		if (error instanceof RangeError)
			return ownedHttpFailure(
				413,
				error.message.includes("structural complexity")
					? "request_too_complex"
					: "request_too_large",
				release,
				request.signal,
				false,
				undefined,
				readOwner,
				deadlineLease,
			);
		if (error instanceof SyntaxError)
			return ownedHttpFailure(
				400,
				"invalid_json",
				release,
				request.signal,
				false,
				undefined,
				readOwner,
				deadlineLease,
			);
		if (error instanceof VaultOverloaded) {
			const refused = ownedHttpFailure(
				429,
				error.failure.kind,
				release,
				request.signal,
				false,
				undefined,
				readOwner,
				deadlineLease,
			);
			refused.headers.set(
				"retry-after",
				String(error.failure.retry_after_seconds),
			);
			return refused;
		}
		return ownedHttpFailure(
			500,
			"internal_error",
			release,
			request.signal,
			false,
			undefined,
			readOwner,
			deadlineLease,
		);
	}
}
