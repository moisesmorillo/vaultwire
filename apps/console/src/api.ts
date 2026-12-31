/**
 * Client of the owner console API. A read is one GET. A change first gets a one-use CSRF state,
 * then sends the change with that state in a header. The server binds the state to the browser
 * cookie, and it keeps one state for each browser, so changes run one after the other.
 * @packageDocumentation
 */
import {
	OWNER_API_CSRF_HEADER,
	OWNER_API_PREFIX,
	OwnerApiCsrfSchema,
	type OwnerApiErrorCode,
} from "@vaultwire/protocol";

/** Path prefix of the API. */
export const API_PREFIX = OWNER_API_PREFIX;

/** Header of the CSRF state. */
export const CSRF_HEADER = OWNER_API_CSRF_HEADER;

/** Name of the browser lock that puts the changes of all tabs in one line. */
export const CHANGE_LOCK = "vaultwire-owner-change";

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
	/** The answer was not an API answer, or its body did not have the shape of the contract. */
	| { readonly kind: "unexpected"; readonly status: number }
	/**
	 * A change left the browser and no answer says what it did. The change is possibly complete,
	 * so the caller must read the facts again before it sends another change.
	 */
	| { readonly kind: "unknown" };

/** Result of one request: the data, or the reason for no data. */
export type ApiResult<T> =
	| { readonly ok: true; readonly data: T }
	| { readonly ok: false; readonly failure: ApiFailure };

/**
 * The check of an answer body. A Zod schema of the protocol package fits. The console trusts no
 * body that the schema of its route refuses.
 */
export interface AnswerSchema<T> {
	/** Check `value` and give the typed data, or say that the shape is wrong. */
	safeParse(
		value: unknown,
	): { readonly success: true; readonly data: T } | { readonly success: false };
}

/** The requests that the console sends. Paths start after the API prefix. */
export interface ConsoleApi {
	/**
	 * Read one resource and check its body with `schema`. `signal` stops the request, which then
	 * gives the offline failure.
	 */
	read<T>(
		path: string,
		schema: AnswerSchema<T>,
		signal?: AbortSignal,
	): Promise<ApiResult<T>>;
	/**
	 * Send one change with a new CSRF state. When the server refuses the state, the change did not
	 * run, so the client tries one more time with a new state. No other failure has a retry. A
	 * failure after the change left the browser, without a refusal that says why, is `unknown`.
	 */
	change<T>(
		path: string,
		body: unknown,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>>;
}

/** The part of the Web Locks API that the client uses. */
export interface ChangeLocks {
	/** Run `work` while this browser holds the lock `name`, in every tab. */
	request<T>(name: string, work: () => Promise<T>): Promise<T>;
}

/**
 * Refusal codes that say that the CSRF state was not valid, so the change did not run. Two tabs
 * of one browser share one state, and a new state replaces the earlier one.
 */
const STATE_REFUSALS: readonly string[] = [
	"csrf_rejected",
	"form_used",
	"import_form_used",
];

/** Tell if a value is a JSON object and not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read the result of one response and check a success body with `schema`. It never throws. */
async function readResult<T>(
	response: Response,
	schema: AnswerSchema<T>,
): Promise<ApiResult<T>> {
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
	if (response.ok) {
		const parsed = schema.safeParse(body);
		return parsed.success ? { ok: true, data: parsed.data } : unexpected;
	}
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
 * Give the result of a change request that left the browser. A network failure, an answer that
 * is not an API answer and the general 5xx refusal do not say if the change ran. They become the
 * `unknown` failure. Each other refusal comes from a check before the change, so it stays.
 */
export function afterDispatch<T>(result: ApiResult<T>): ApiResult<T> {
	if (result.ok) return result;
	const { failure } = result;
	const unknown =
		failure.kind === "offline" ||
		failure.kind === "unexpected" ||
		(failure.kind === "refused" &&
			failure.status >= 500 &&
			failure.code === "unavailable");
	return unknown ? { ok: false, failure: { kind: "unknown" } } : result;
}

/** Give the Web Locks manager of the browser, or `undefined` in a browser without it. */
function browserLocks(): ChangeLocks | undefined {
	return typeof navigator === "object" && navigator.locks
		? (navigator.locks as unknown as ChangeLocks)
		: undefined;
}

/**
 * Make the API client. `fetcher` is the fetch function of the page. Each request sends the
 * session cookie to the same origin only and does not follow a redirect. `locks` puts the
 * changes of all tabs of the browser in one line, because the server keeps one CSRF state for
 * each browser. Without it, a change of another tab can replace the state, and the one retry
 * handles that.
 */
export function createConsoleApi(
	fetcher: typeof fetch,
	locks: ChangeLocks | undefined = browserLocks(),
): ConsoleApi {
	/** Send one request and read its result. A network error is the offline failure. */
	const send = async <T>(
		path: string,
		init: RequestInit,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>> => {
		try {
			return await readResult<T>(
				await fetcher(`${API_PREFIX}${path}`, {
					credentials: "same-origin",
					redirect: "manual",
					...init,
				}),
				schema,
			);
		} catch {
			return { ok: false, failure: { kind: "offline" } };
		}
	};
	/** Get a state, then send the change with it. A failure before the change is as it is. */
	const changeOnce = async <T>(
		path: string,
		body: unknown,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>> => {
		const state = await send("/csrf", { method: "POST" }, OwnerApiCsrfSchema);
		if (!state.ok) return state;
		return afterDispatch(
			await send<T>(
				path,
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						[CSRF_HEADER]: state.data.csrf,
					},
					body: JSON.stringify(body),
				},
				schema,
			),
		);
	};
	/** Send one change, and one more time when the server refused only the state. */
	const changeWithRetry = async <T>(
		path: string,
		body: unknown,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>> => {
		const first = await changeOnce<T>(path, body, schema);
		const stateRefused =
			!first.ok &&
			first.failure.kind === "refused" &&
			STATE_REFUSALS.includes(first.failure.code);
		return stateRefused ? changeOnce<T>(path, body, schema) : first;
	};
	let queue: Promise<unknown> = Promise.resolve();
	return {
		read: (path, schema, signal) => send(path, { signal }, schema),
		change: <T>(path: string, body: unknown, schema: AnswerSchema<T>) => {
			const run = queue.then(() =>
				locks
					? locks.request(CHANGE_LOCK, () =>
							changeWithRetry<T>(path, body, schema),
						)
					: changeWithRetry<T>(path, body, schema),
			);
			// A lock failure must not stop each later change.
			queue = run.catch(() => undefined);
			return run;
		},
	};
}
