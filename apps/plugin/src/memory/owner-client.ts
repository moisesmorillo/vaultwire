import type { OAuthTransportResponse } from "@plugin/infrastructure/oauth-transport";
import { OwnerSessionUnavailableError } from "@plugin/memory/owner-session";
import {
	type MemoryDeletionPreview,
	type MemoryDeletionPreviewRequest,
	MemoryDeletionPreviewRequestSchema,
	MemoryDeletionPreviewSchema,
	type MemoryDeletionReceipt,
	MemoryDeletionReceiptSchema,
	type MemoryDeletionRequest,
	MemoryDeletionRequestSchema,
	type MemoryOwnerAction,
	type MemoryOwnerActionResult,
	MemoryOwnerActionResultSchema,
	MemoryOwnerActionSchema,
	MemoryOwnerErrorSchema,
	type MemoryOwnerIssues,
	MemoryOwnerIssuesSchema,
	type MemoryOwnerState,
	MemoryOwnerStateSchema,
	type MemoryPromotionPreview,
	type MemoryPromotionPreviewRequest,
	MemoryPromotionPreviewRequestSchema,
	MemoryPromotionPreviewSchema,
	type MemoryPromotionRequest,
	MemoryPromotionRequestSchema,
	type MemoryPromotionResult,
	MemoryPromotionResultSchema,
} from "@vaultwire/protocol";

/** Route of the owner state read. */
const STATE_PATH = "/console/v1/memory";
/**
 * Route of the open memory issues and the semantic budget use. A server before this route
 * answers `404` with a text body, which the client reports as `failed`.
 */
const ISSUES_PATH = "/console/v1/memory/issues";
/** Route of every owner action. */
const ACTIONS_PATH = "/console/v1/memory/actions";
/** Route prefix of the record deletion and promotion contracts. */
const RECORDS_PATH = "/console/v1/memory/records";

/** Structural view of a protocol Zod schema: the one method that the client calls. */
interface Parser<T> {
	/** Parses an untrusted value without throwing. */
	safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** One request through the owner session. `OwnerSession.request` has this shape. */
export type OwnerRequest = (
	path: string,
	options?: { method?: string; body?: string },
) => Promise<OAuthTransportResponse>;

/**
 * Closed failure of one owner call. `stale_revision` carries the current owner revision.
 * `unauthorized` means the owner token is absent, expired or refused. `failed` covers a network
 * failure and every response that the protocol schemas do not accept.
 */
export type OwnerFailure =
	| { kind: "stale_revision"; owner_revision: number }
	| {
			kind:
				| "not_found"
				| "in_use"
				| "invalid_request"
				| "not_implemented"
				| "memory_disabled"
				| "unavailable"
				| "unauthorized"
				| "failed";
	  };

/** Result of one owner call: the parsed value, or one closed failure. */
export type OwnerResult<T> =
	| { ok: true; value: T }
	| { ok: false; error: OwnerFailure };

/** Owner console operations that the memory panel uses. */
export interface OwnerMemoryApi {
	/** Reads the owner state, with the owner revision that every action must name. */
	readState(): Promise<OwnerResult<MemoryOwnerState>>;
	/** Reads the open memory issues and the semantic budget use. It has no owner revision. */
	readIssues(): Promise<OwnerResult<MemoryOwnerIssues>>;
	/** Applies one owner action at its `expected_owner_revision`. */
	act(action: MemoryOwnerAction): Promise<OwnerResult<MemoryOwnerActionResult>>;
	/** Asks for a deletion preview of one selection. It changes nothing. */
	previewDeletion(
		request: MemoryDeletionPreviewRequest,
	): Promise<OwnerResult<MemoryDeletionPreview>>;
	/** Confirms a deletion at the preview hash, the epoch and every observed ledger revision. */
	confirmDeletion(
		request: MemoryDeletionRequest,
	): Promise<OwnerResult<MemoryDeletionReceipt>>;
	/** Asks for the proposed general text of project records. It changes nothing. */
	previewPromotion(
		request: MemoryPromotionPreviewRequest,
	): Promise<OwnerResult<MemoryPromotionPreview>>;
	/** Confirms a promotion with the reviewed general text. */
	confirmPromotion(
		request: MemoryPromotionRequest,
	): Promise<OwnerResult<MemoryPromotionResult>>;
}

/**
 * Typed owner console client. Each request body passes its protocol schema before it leaves the
 * plugin, so an invalid action is never sent. Each response passes its protocol schema before the
 * panel sees it. The client never retries: a stale revision goes back to the caller.
 */
export class OwnerMemoryClient implements OwnerMemoryApi {
	/** Binds the client to one owner session request function. */
	constructor(private readonly request: OwnerRequest) {}

	/** Reads the owner state. */
	readState(): Promise<OwnerResult<MemoryOwnerState>> {
		return this.call(STATE_PATH, null, MemoryOwnerStateSchema);
	}

	/** Reads the open memory issues and the semantic budget use. */
	readIssues(): Promise<OwnerResult<MemoryOwnerIssues>> {
		return this.call(ISSUES_PATH, null, MemoryOwnerIssuesSchema);
	}

	/** Applies one owner action. */
	act(
		action: MemoryOwnerAction,
	): Promise<OwnerResult<MemoryOwnerActionResult>> {
		return this.send(
			ACTIONS_PATH,
			MemoryOwnerActionSchema,
			action,
			MemoryOwnerActionResultSchema,
		);
	}

	/** Asks for a deletion preview. */
	previewDeletion(
		request: MemoryDeletionPreviewRequest,
	): Promise<OwnerResult<MemoryDeletionPreview>> {
		return this.send(
			`${RECORDS_PATH}/deletions/preview`,
			MemoryDeletionPreviewRequestSchema,
			request,
			MemoryDeletionPreviewSchema,
		);
	}

	/** Confirms a deletion. */
	confirmDeletion(
		request: MemoryDeletionRequest,
	): Promise<OwnerResult<MemoryDeletionReceipt>> {
		return this.send(
			`${RECORDS_PATH}/deletions`,
			MemoryDeletionRequestSchema,
			request,
			MemoryDeletionReceiptSchema,
		);
	}

	/** Asks for a promotion preview. */
	previewPromotion(
		request: MemoryPromotionPreviewRequest,
	): Promise<OwnerResult<MemoryPromotionPreview>> {
		return this.send(
			`${RECORDS_PATH}/promotions/preview`,
			MemoryPromotionPreviewRequestSchema,
			request,
			MemoryPromotionPreviewSchema,
		);
	}

	/** Confirms a promotion. */
	confirmPromotion(
		request: MemoryPromotionRequest,
	): Promise<OwnerResult<MemoryPromotionResult>> {
		return this.send(
			`${RECORDS_PATH}/promotions`,
			MemoryPromotionRequestSchema,
			request,
			MemoryPromotionResultSchema,
		);
	}

	/**
	 * Parses one request body with its schema and posts it. An invalid body returns
	 * `invalid_request` and sends nothing.
	 */
	private send<Out>(
		path: string,
		requestSchema: Parser<unknown>,
		body: unknown,
		responseSchema: Parser<Out>,
	): Promise<OwnerResult<Out>> {
		const parsed = requestSchema.safeParse(body);
		if (!parsed.success)
			return Promise.resolve({ ok: false, error: { kind: "invalid_request" } });
		return this.call(path, JSON.stringify(parsed.data), responseSchema);
	}

	/** Sends one request and maps its response to a parsed value or one closed failure. */
	private async call<Out>(
		path: string,
		body: string | null,
		responseSchema: Parser<Out>,
	): Promise<OwnerResult<Out>> {
		let response: OAuthTransportResponse;
		try {
			response = await this.request(
				path,
				body === null ? { method: "GET" } : { method: "POST", body },
			);
		} catch (error) {
			return {
				ok: false,
				error: {
					kind:
						error instanceof OwnerSessionUnavailableError
							? "unauthorized"
							: "failed",
				},
			};
		}
		if (response.status === 401)
			return { ok: false, error: { kind: "unauthorized" } };
		const json = parseJson(response.text);
		if (response.status === 200) {
			const value = responseSchema.safeParse(json);
			return value.success
				? { ok: true, value: value.data }
				: { ok: false, error: { kind: "failed" } };
		}
		const failure = MemoryOwnerErrorSchema.safeParse(json);
		if (!failure.success) return { ok: false, error: { kind: "failed" } };
		if (failure.data.error === "stale_revision")
			return response.status === 412
				? {
						ok: false,
						error: {
							kind: "stale_revision",
							owner_revision: failure.data.owner_revision,
						},
					}
				: { ok: false, error: { kind: "failed" } };
		return { ok: false, error: { kind: failure.data.error } };
	}
}

/** Parses response text as JSON, or returns `undefined` for text that is not JSON. */
function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
