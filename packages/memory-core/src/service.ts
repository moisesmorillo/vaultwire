/**
 * HTTP client of the memory routes. Every call has an abort deadline and returns a typed reply,
 * never a thrown error. The answer readers of `@vaultwire/protocol` check each body. A malformed
 * reply counts as a failure and never as data. A field of a later Worker goes away here.
 * @packageDocumentation
 */

import { noteUnauthorized } from "@memory-core/grant-state";
import { MEMORY_PATHS } from "@memory-core/oauth";
import type { MemoryRuntime } from "@memory-core/runtime";
import { noteFeatures } from "@memory-core/service-features";
import {
	MEMORY_FEATURES_HEADER,
	type MemoryCaptureRequest,
	type MemoryError,
	MemoryErrorAnswerSchema,
	MemoryHandshakeAnswerSchema,
	type MemoryHandshakeResult,
	MemoryImportCountAnswerSchema,
	MemoryImportStageAnswerSchema,
	type MemoryImportStageRequest,
	MemoryRecallAnswerSchema,
	type MemoryRecallRequest,
	type MemoryRecallResult,
} from "@vaultwire/protocol";
import type { z } from "zod";

/**
 * Raw outcome of one memory call: an HTTP reply with its parsed JSON body (`undefined` when it
 * is not JSON) and its `MEMORY_FEATURES_HEADER`, or `null` without that header, a `timeout` at the deadline, or a `network` failure before any reply.
 */
export type ServiceReply =
	| { kind: "reply"; status: number; body: unknown; features: string | null }
	| { kind: "timeout" }
	| { kind: "network" };

/** Typed outcome: a valid result, a parsed memory error, or another failure. */
export type ServiceResult<T> =
	| { ok: true; value: T }
	| { ok: false; status: number; error: MemoryError | undefined }
	| {
			ok: false;
			status: 0;
			error: undefined;
			failure: "timeout" | "network" | "malformed";
	  };

/**
 * POST `body` as JSON to `origin + path` with a bearer token. Aborts at `timeoutMs` and also
 * when `signal` aborts. Reads the whole reply body inside the same deadline.
 */
export async function postMemory(
	runtime: MemoryRuntime,
	request: CallOptions & { path: string; body: unknown },
): Promise<ServiceReply> {
	return requestMemory(runtime, request);
}

/** Send a bodyless GET or a JSON POST. The same deadline covers the response body. */
async function requestMemory(
	runtime: MemoryRuntime,
	request: CallOptions & { path: string; body?: unknown },
): Promise<ServiceReply> {
	if (request.signal?.aborted) return { kind: "timeout" };
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(),
		Math.max(0, request.timeoutMs),
	);
	/** Forward an abort of the caller's signal to this request. */
	const onAbort = () => controller.abort();
	request.signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const post = "body" in request;
		const response = await runtime.fetch(`${request.origin}${request.path}`, {
			method: post ? "POST" : "GET",
			headers: {
				authorization: `Bearer ${request.token}`,
				...(post ? { "content-type": "application/json" } : {}),
			},
			...(post ? { body: JSON.stringify(request.body) } : {}),
			signal: controller.signal,
		});
		const text = await response.text();
		let body: unknown;
		try {
			body = text === "" ? undefined : JSON.parse(text);
		} catch {
			body = undefined;
		}
		return {
			kind: "reply",
			status: response.status,
			body,
			features: response.headers.get(MEMORY_FEATURES_HEADER),
		};
	} catch {
		return controller.signal.aborted
			? { kind: "timeout" }
			: { kind: "network" };
	} finally {
		clearTimeout(timer);
		request.signal?.removeEventListener("abort", onAbort);
	}
}

/**
 * Turn one raw reply into a typed result. A `200` must match `schema`. Another status gives
 * its parsed memory error, or `undefined` for a body that is not a memory error.
 */
export function typedResult<T>(
	reply: ServiceReply,
	schema: z.ZodType<T>,
): ServiceResult<T> {
	if (reply.kind !== "reply")
		return { ok: false, status: 0, error: undefined, failure: reply.kind };
	if (reply.status === 200) {
		const parsed = schema.safeParse(reply.body);
		return parsed.success
			? { ok: true, value: parsed.data }
			: { ok: false, status: 0, error: undefined, failure: "malformed" };
	}
	const error = MemoryErrorAnswerSchema.safeParse(reply.body);
	return {
		ok: false,
		status: reply.status,
		error: error.success ? error.data : undefined,
	};
}

/** Common fields of one authenticated memory call. */
interface CallOptions {
	/** Service origin of the binding. */
	origin: string;
	/** Bearer access token. */
	token: string;
	/** Milliseconds until the call aborts. */
	timeoutMs: number;
	/** Extra abort signal, for example the hook deadline. */
	signal?: AbortSignal;
}

/** Keep a `401` of `result` for the next token read of this process, and return `result`. */
function noted<T>(
	runtime: MemoryRuntime,
	token: string,
	result: ServiceResult<T>,
): ServiceResult<T> {
	if (!result.ok && result.status === 401)
		noteUnauthorized(runtime, token, result.error?.error);
	return result;
}

/** Run one handshake for the pinned remote and the host session. */
export async function handshake(
	runtime: MemoryRuntime,
	options: CallOptions & { remote: string; session: string },
): Promise<ServiceResult<MemoryHandshakeResult>> {
	const reply = await postMemory(runtime, {
		...options,
		path: MEMORY_PATHS.handshake,
		body: { remote: options.remote, session: options.session },
	});
	return noted(
		runtime,
		options.token,
		typedResult(reply, MemoryHandshakeAnswerSchema),
	);
}

/** Run one recall with locally filtered terms, and keep the features that the reply names. */
export async function recall(
	runtime: MemoryRuntime,
	options: CallOptions & { request: MemoryRecallRequest },
): Promise<ServiceResult<MemoryRecallResult>> {
	const reply = await postMemory(runtime, {
		...options,
		path: MEMORY_PATHS.recall,
		body: options.request,
	});
	if (reply.kind === "reply")
		noteFeatures(runtime, options.origin, reply.features);
	return noted(
		runtime,
		options.token,
		typedResult(reply, MemoryRecallAnswerSchema),
	);
}

/** Read only the project total. Keep the same feature and grant signals as staging. */
export async function countImports(
	runtime: MemoryRuntime,
	options: CallOptions,
) {
	const reply = await requestMemory(runtime, {
		...options,
		path: MEMORY_PATHS.import,
	});
	if (reply.kind === "reply")
		noteFeatures(runtime, options.origin, reply.features);
	return noted(
		runtime,
		options.token,
		typedResult(reply, MemoryImportCountAnswerSchema),
	);
}

/** Send one fact for owner review. Like recall, keep the feature header and note a rejected grant. */
export async function stageImport(
	runtime: MemoryRuntime,
	options: CallOptions & { request: MemoryImportStageRequest },
) {
	const reply = await postMemory(runtime, {
		...options,
		path: MEMORY_PATHS.import,
		body: options.request,
	});
	if (reply.kind === "reply")
		noteFeatures(runtime, options.origin, reply.features);
	return noted(
		runtime,
		options.token,
		typedResult(reply, MemoryImportStageAnswerSchema),
	);
}

/** Send one persisted capture request and return the raw reply for result mapping. */
export function capture(
	runtime: MemoryRuntime,
	options: CallOptions & { request: MemoryCaptureRequest },
): Promise<ServiceReply> {
	return postMemory(runtime, {
		...options,
		path: MEMORY_PATHS.capture,
		body: options.request,
	});
}
