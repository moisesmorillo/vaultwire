import { TransferTokenSchema } from "@vaultwire/protocol";
import {
	type AttachmentTransferGateway,
	executeGrantedUpload,
	transferTokenHash,
} from "@worker/application/attachment-transfers";
import type { BlobContentStore } from "@worker/application/blobs";
import { FileOperationDenied } from "@worker/application/files";
import { attachmentContentType } from "@worker/application/mcp-attachments";
import type { TextVaultGateway } from "@worker/application/text-files";
import { refuseVaultOverload } from "@worker/application/vault-overload";
import type { Env } from "@worker/env";
import { readContentResponse } from "@worker/transport/content-reads";
import {
	fileFailureResponse,
	withMutationResponse,
} from "@worker/transport/mutation-response";

/** Vault calls that the two capability routes need, with the grant authority. */
export type TransferRouteGateway = Pick<
	TextVaultGateway,
	| "beginMutation"
	| "authorizeBlob"
	| "commitBlob"
	| "finishAdmission"
	| "authorize"
	| "readText"
	| "readBlobMetadata"
> &
	AttachmentTransferGateway;

/** Exact path form of both capability routes: one route name and one path segment. */
const TRANSFER_ROUTE = /^\/v1\/(uploads|downloads)\/([^/]*)$/;

/** Route name to the one allowed method and the grant kind. */
const TRANSFER_ROUTES = {
	uploads: { method: "PUT", kind: "upload" },
	downloads: { method: "GET", kind: "download" },
} as const;

/** Canonical decimal byte count without a sign, space, or leading zero. */
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;

/**
 * Encode a file name for `filename*=UTF-8''<value>` (RFC 8187): UTF-8 percent-encoding of every
 * byte outside the attr-char set. `encodeURIComponent` leaves `!'()*` alone, so those are encoded too.
 */
function encodeAttrChars(name: string): string {
	return encodeURIComponent(name).replace(
		/[!'()*]/g,
		(character) =>
			`%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
	);
}

/**
 * Build the handler of the two capability routes, which carry no bearer token: the token in the
 * URL is the only credential. `PUT /v1/uploads/<token>` runs the one upload of an upload grant.
 * `GET /v1/downloads/<token>` streams the bound revision once. Another method gets `405` with
 * `Allow`. A malformed, unknown, expired, or other-kind token, and a used download token, get one
 * `404 not_found`. A used upload token replays its stored receipt until it expires.
 * A revoked issuing grant gets `401 revoked` and a missing route scope `403 forbidden_scope`, both
 * before any storage access. The handler never logs or echoes the token. The caller must strip
 * provider identity headers, because this handler acts only as the grant's issuing client.
 */
export function createTransferHandler(
	resolveGateway: (env: Env, request: Request) => TransferRouteGateway,
	resolveBlobs: (env: Env) => BlobContentStore,
): ExportedHandler<Env> {
	return {
		/** Dispatch one capability request after the method and token-shape checks. */
		async fetch(request, env) {
			const match = TRANSFER_ROUTE.exec(new URL(request.url).pathname);
			const routeName = match?.[1];
			if (routeName !== "uploads" && routeName !== "downloads")
				return fileFailureResponse({ kind: "not_found" });
			const route = TRANSFER_ROUTES[routeName];
			if (request.method !== route.method)
				return new Response(null, {
					status: 405,
					headers: { allow: route.method, "cache-control": "no-store" },
				});
			const token = TransferTokenSchema.safeParse(match?.[2]);
			if (!token.success) return fileFailureResponse({ kind: "not_found" });
			try {
				const gateway = refuseVaultOverload(
					resolveGateway(env, request as Request),
				);
				const tokenHash = await transferTokenHash(token.data);
				return route.kind === "upload"
					? await handleUpload(
							request as Request,
							gateway,
							resolveBlobs(env),
							tokenHash,
						)
					: await handleDownload(
							request as Request,
							gateway,
							resolveBlobs(env),
							tokenHash,
						);
			} catch (error) {
				return fileFailureResponse(
					error instanceof FileOperationDenied
						? error.failure
						: { kind: "internal_error" },
				);
			}
		},
	};
}

/**
 * Run the upload of one grant. `Content-Length` is required and must equal the grant size.
 * `X-Content-SHA256` and `X-Content-Size` are optional, and each must equal the grant when
 * present. Any mismatch is `400 invalid_request` before a body read. The success response has the
 * REST `PUT /v1/files` shape: status, JSON receipt, and `ETag`.
 */
async function handleUpload(
	request: Request,
	gateway: TransferRouteGateway,
	store: BlobContentStore,
	tokenHash: string,
): Promise<Response> {
	const found = await gateway.findTransferGrant(tokenHash, "upload");
	if (!found.ok) return fileFailureResponse(found.failure);
	const grant = found.grant;
	const length = request.headers.get("content-length");
	const declaredHash = request.headers.get("x-content-sha256");
	const declaredSize = request.headers.get("x-content-size");
	if (
		length === null ||
		!DECIMAL.test(length) ||
		Number(length) !== grant.size ||
		(declaredHash !== null && declaredHash !== grant.hash) ||
		(declaredSize !== null && declaredSize !== String(grant.size))
	)
		return fileFailureResponse({ kind: "invalid_request" });
	return withMutationResponse(async (responseProduction) => {
		const result = await executeGrantedUpload(
			gateway,
			store,
			tokenHash,
			grant,
			request.body ?? new Blob([]).stream(),
			request.signal,
			responseProduction,
		);
		if (!result.ok) return fileFailureResponse(result.failure);
		return Response.json(result.response.body, {
			status: result.response.status,
			headers: {
				ETag: result.response.body.etag,
				"Cache-Control": "no-transform",
			},
		});
	});
}

/**
 * Stream the revision of one download grant through the REST read path: durable read admission,
 * the shared read slot, and exact fixed-length framing. The metadata check refuses a tombstone
 * with `404 not_found` and another revision with `412 precondition_failed`. Only then does the
 * grant move from open to used, once, right before the body starts. A concurrent second use gets
 * `404 not_found`. Ranges are not served, so the response is always the whole file.
 */
async function handleDownload(
	request: Request,
	gateway: TransferRouteGateway,
	store: BlobContentStore,
	tokenHash: string,
): Promise<Response> {
	const found = await gateway.findTransferGrant(tokenHash, "download");
	if (!found.ok) return fileFailureResponse(found.failure);
	const grant = found.grant;
	// Build every header value before the read owns a slot, so no later step can throw.
	const name = grant.path.slice(grant.path.lastIndexOf("/") + 1);
	const disposition = `attachment; filename*=UTF-8''${encodeAttrChars(name)}`;
	const contentType = attachmentContentType(grant.path);
	const bound: Parameters<typeof readContentResponse>[0] = {
		authorize: (...args) => gateway.authorize(...args),
		finishAdmission: (...args) => gateway.finishAdmission(...args),
		readText: (...args) => gateway.readText(...args),
		/** Select current metadata, then hold it to the grant ETag and take the one use. */
		readBlobMetadata: async (...args) => {
			const selected = await gateway.readBlobMetadata(...args);
			if (!selected.ok) return selected;
			const metadata = selected.body;
			if (metadata.deleted)
				return { ok: false, failure: { kind: "not_found" } };
			if (metadata.etag !== grant.etag)
				return {
					ok: false,
					failure: {
						kind: "precondition_failed",
						etag: metadata.etag,
						hash: metadata.hash,
						deleted: false,
					},
				};
			if (!(await gateway.markTransferGrantUsed(tokenHash, "download")))
				return { ok: false, failure: { kind: "not_found" } };
			return selected;
		},
	};
	const response = await readContentResponse(
		bound,
		() => store,
		grant.context,
		{ path: grant.path },
		new Request(request.url, { signal: request.signal }),
	);
	if (!response.ok) return response;
	response.headers.delete("Accept-Ranges");
	response.headers.delete("X-File-Large");
	response.headers.set("Content-Type", contentType);
	response.headers.set("Content-Disposition", disposition);
	response.headers.set("Cache-Control", "no-store, no-transform");
	// The service origin also serves OAuth consent and the owner console. An SVG, HTML-like text,
	// or JSON file must never render or run there, even when a browser ignores the disposition.
	response.headers.set("X-Content-Type-Options", "nosniff");
	response.headers.set(
		"Content-Security-Policy",
		"default-src 'none'; sandbox",
	);
	return response;
}
