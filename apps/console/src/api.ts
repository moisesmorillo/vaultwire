/**
 * Client of the owner console API. A read is one GET. A change first gets a one-use CSRF state,
 * then sends the change with that state in a header. The server binds the state to the browser
 * cookie, and it keeps one state for each browser, so changes run one after the other.
 * @packageDocumentation
 */
import type { OwnerApiErrorCode } from "@vaultwire/protocol";

/** Path prefix of the API. It equals `OWNER_API_PREFIX` of the protocol package. */
export const API_PREFIX = "/owner/api/v1";

/** Header of the CSRF state. It equals `OWNER_API_CSRF_HEADER` of the protocol package. */
export const CSRF_HEADER = "x-vaultwire-csrf";

/** Code of a refusal: an API error code or the blob collection outage, which has its own body. */
export type RefusalCode = OwnerApiErrorCode | "blob_gc_unavailable";

/** Why a request gave no data. */
export type ApiFailure =
	/** The request did not reach the server. */
	| { readonly kind: "offline" }
	/** Cloudflare Access wants a new sign-in. */
	| { readonly kind: "session" }
	/** The server refused the request and said why. `message` is the English server text. */
	| {
			readonly kind: "refused";
			readonly status: number;
			readonly code: RefusalCode;
			readonly message: string;
			/** Capacity limit that stopped an import. */
			readonly limit?: string;
	  }
	/** The answer was not an API answer. */
	| { readonly kind: "unexpected"; readonly status: number };

/** Result of one request: the data, or the reason for no data. */
export type ApiResult<T> =
	| { readonly ok: true; readonly data: T }
	| { readonly ok: false; readonly failure: ApiFailure };

/** The requests that the console sends. Paths start after the API prefix. */
export interface ConsoleApi {
	/** Read one resource. The caller names the shape, which the server guarantees. */
	read<T>(path: string): Promise<ApiResult<T>>;
	/**
	 * Send one change with a new CSRF state. When the server refuses the state, the change did not
	 * run, so the client tries one more time with a new state. No other failure has a retry.
	 */
	change<T>(path: string, body: unknown): Promise<ApiResult<T>>;
}

/** Tell if a value is a JSON object and not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read the result of one response. It never throws. */
async function readResult<T>(response: Response): Promise<ApiResult<T>> {
	// With `redirect: "manual"`, the Access sign-in redirect arrives as an opaque redirect.
	if (response.type === "opaqueredirect" || response.status === 401)
		return { ok: false, failure: { kind: "session" } };
	const unexpected: ApiResult<T> = {
		ok: false,
		failure: { kind: "unexpected", status: response.status },
	};
	if (!(response.headers.get("content-type") ?? "").includes("json"))
		return unexpected;
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		return unexpected;
	}
	if (response.ok)
		return body === null || typeof body !== "object"
			? unexpected
			: { ok: true, data: body as T };
	if (!isRecord(body)) return unexpected;
	if (body.kind === "blob_gc_unavailable")
		return {
			ok: false,
			failure: {
				kind: "refused",
				status: response.status,
				code: "blob_gc_unavailable",
				message: "",
			},
		};
	if (typeof body.code !== "string" || typeof body.message !== "string")
		return unexpected;
	return {
		ok: false,
		failure: {
			kind: "refused",
			status: response.status,
			code: body.code as RefusalCode,
			message: body.message,
			...(typeof body.limit === "string" ? { limit: body.limit } : {}),
		},
	};
}

/**
 * Make the API client. `fetcher` is the fetch function of the page. Each request sends the
 * session cookie to the same origin only and does not follow a redirect.
 */
export function createConsoleApi(fetcher: typeof fetch): ConsoleApi {
	/** Send one request and read its result. A network error is the offline failure. */
	const send = async <T>(
		path: string,
		init: RequestInit,
	): Promise<ApiResult<T>> => {
		try {
			return await readResult<T>(
				await fetcher(`${API_PREFIX}${path}`, {
					credentials: "same-origin",
					redirect: "manual",
					...init,
				}),
			);
		} catch {
			return { ok: false, failure: { kind: "offline" } };
		}
	};
	/** Get a state, then send the change with it. */
	const changeOnce = async <T>(
		path: string,
		body: unknown,
	): Promise<ApiResult<T>> => {
		const state = await send<{ csrf?: unknown }>("/csrf", { method: "POST" });
		if (!state.ok) return state;
		if (typeof state.data.csrf !== "string")
			return { ok: false, failure: { kind: "unexpected", status: 200 } };
		return send<T>(path, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				[CSRF_HEADER]: state.data.csrf,
			},
			body: JSON.stringify(body),
		});
	};
	let queue: Promise<unknown> = Promise.resolve();
	return {
		read: (path) => send(path, {}),
		change: <T>(path: string, body: unknown) => {
			const run = queue.then(async () => {
				const first = await changeOnce<T>(path, body);
				const rejected =
					!first.ok &&
					first.failure.kind === "refused" &&
					first.failure.code === "csrf_rejected";
				return rejected ? changeOnce<T>(path, body) : first;
			});
			queue = run;
			return run;
		},
	};
}
