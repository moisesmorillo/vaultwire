/**
 * Client of the owner console API. A read is one GET. A change first gets a one-use CSRF state,
 * then sends the change with that state in a header. The server binds the state to the browser
 * cookie, and it keeps one state for each browser, so changes run one after the other.
 *
 * The client sends a change one time. After the change left the browser, only a documented
 * refusal that the server gives before the effect proves that nothing changed. Each other
 * failure is the `unknown` failure, and the caller must read the facts again.
 * @packageDocumentation
 */
import {
	OWNER_API_CSRF_HEADER,
	OWNER_API_PREFIX,
	OWNER_API_REFUSALS_BEFORE_EFFECT_5XX,
	OwnerApiCsrfSchema,
	type OwnerApiErrorCode,
	OwnerApiErrorSchema,
	type OwnerPreferences,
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
			/**
			 * The stored owner preferences, which the `412 stale_revision` answer of a preferences
			 * change gives. The refused change did not alter them.
			 */
			readonly preferences?: OwnerPreferences;
	  }
	/** The answer was not an API answer: no JSON, or an error without an API error body. */
	| { readonly kind: "unexpected"; readonly status: number }
	/**
	 * The answer was an API answer, but not of the contract that this console knows: a success
	 * body with another shape, or an error with a code that is not known. The console and the
	 * server then have different versions, and a page reload gets the current console.
	 */
	| { readonly kind: "mismatch"; readonly status: number }
	/**
	 * The console did not send the change, so nothing changed. `busy`: a change of another tab
	 * held the browser lock for the full wait. `lock`: the browser refused the lock.
	 */
	| { readonly kind: "not_sent"; readonly reason: "busy" | "lock" }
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
	/** Check `value` and give the typed data, or say that the shape is wrong and where. */
	safeParse(value: unknown):
		| { readonly success: true; readonly data: T }
		| {
				readonly success: false;
				/** The problems, as Zod gives them. Absent for a check that gives no detail. */
				readonly error?: { readonly issues: readonly ShapeIssue[] };
		  };
}

/** One problem of a body: what is wrong, where, and the keys that the schema does not know. */
export interface ShapeIssue {
	/** Kind of the problem. `unrecognized_keys` is a field that the schema does not know. */
	readonly code?: string;
	/** Place of the problem in the body. */
	readonly path?: readonly PropertyKey[];
	/** The unknown keys of an `unrecognized_keys` problem. */
	readonly keys?: readonly string[];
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
	 * Send one change with a new CSRF state. The client sends it one time and never again by
	 * itself. A failure before the change left the browser says that nothing changed. A failure
	 * after that is `unknown`, except a documented refusal that comes before the effect. It never
	 * rejects.
	 */
	change<T>(
		path: string,
		body: unknown,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>>;
	/**
	 * Tell `listener` each time a change of this tab waits for a change of another tab longer
	 * than a moment. It gives the function that removes the listener. Absent in a client without
	 * a browser lock.
	 */
	onWaiting?(listener: () => void): () => void;
}

/** The part of the Web Locks API that the client uses. */
export interface ChangeLocks {
	/**
	 * Run `work` while this browser holds the lock `name`, in every tab. An abort of `signal`
	 * before the browser gives the lock rejects the request, and `work` does not run.
	 */
	request(
		name: string,
		options: { signal: AbortSignal },
		work: () => Promise<void>,
	): Promise<unknown>;
}

/** Time limits of a change, in milliseconds. */
export interface ChangeLimits {
	/** Most wait for the browser lock. After it, the change fails and is not sent. */
	readonly lockWait: number;
	/** Wait for the browser lock after which the client tells the `onWaiting` listeners. */
	readonly waitNotice: number;
	/** Most time of the state request. After it, the change fails and is not sent. */
	readonly stateTimeLimit: number;
	/** Most time of the change request. After it, the result of the change is unknown. */
	readonly changeTimeLimit: number;
}

/**
 * Default limits. One change holds the lock for at most the two request limits, 40 s. Another
 * tab waits 15 s, then it says that nothing changed, so no tab waits without end.
 */
export const CHANGE_LIMITS: ChangeLimits = {
	lockWait: 15_000,
	waitNotice: 2_000,
	stateTimeLimit: 10_000,
	changeTimeLimit: 30_000,
};

/**
 * Refusal codes that say that the CSRF state was not valid. Before the change runs, the server
 * consumes the state. So this refusal also answers a request that the browser sent a second
 * time after the first one ran and its connection dropped. It does not prove that nothing
 * changed.
 */
const STATE_REFUSALS: readonly string[] = [
	"csrf_rejected",
	"form_used",
	"import_form_used",
];

/** The 5xx refusal codes that the server gives before the effect of a change. */
const BEFORE_EFFECT_5XX: readonly string[] =
	OWNER_API_REFUSALS_BEFORE_EFFECT_5XX;

/**
 * Check a body with `schema`. A field that the schema does not know is not a problem: a newer
 * server can add a field, and this console does not use it. The check removes such fields and
 * runs again. Each field that the schema knows keeps its strict check. `null` when the body
 * does not fit.
 */
export function parseAnswer<T>(
	schema: AnswerSchema<T>,
	body: unknown,
): { readonly data: T } | null {
	const first = schema.safeParse(body);
	if (first.success) return { data: first.data };
	const issues = first.error?.issues ?? [];
	const onlyExtra =
		issues.length > 0 &&
		issues.every((issue) => issue.code === "unrecognized_keys" && issue.keys);
	if (!onlyExtra) return null;
	// The body came from JSON, so this copy is complete.
	const copy: unknown = JSON.parse(JSON.stringify(body));
	for (const issue of issues) {
		let target: unknown = copy;
		for (const key of issue.path ?? [])
			target =
				isRecord(target) || Array.isArray(target)
					? (target as Record<PropertyKey, unknown>)[key]
					: undefined;
		if (!isRecord(target)) return null;
		for (const key of issue.keys ?? []) delete target[key];
	}
	const second = schema.safeParse(copy);
	return second.success ? { data: second.data } : null;
}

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
	const mismatch: ApiResult<T> = {
		ok: false,
		failure: { kind: "mismatch", status: response.status },
	};
	if (response.ok) {
		const parsed = parseAnswer(schema, body);
		return parsed ? { ok: true, data: parsed.data } : mismatch;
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
	// Only a code of the contract is a refusal. The console must not read a code that it does
	// not know as a reason that it knows.
	const error = parseAnswer(OwnerApiErrorSchema, body);
	if (!error) return typeof body.code === "string" ? mismatch : unexpected;
	return {
		ok: false,
		failure: {
			kind: "refused",
			status: response.status,
			code: error.data.code,
			message: error.data.message,
			...(error.data.limit === undefined ? {} : { limit: error.data.limit }),
			...(error.data.preferences === undefined
				? {}
				: { preferences: error.data.preferences }),
		},
	};
}

/**
 * Give the result of a change request that left the browser. Only a refusal of the contract
 * that the server gives before the effect proves that nothing changed: each 4xx refusal except
 * a refused CSRF state, and the 5xx codes of `OWNER_API_REFUSALS_BEFORE_EFFECT_5XX`. A network
 * failure, a time limit, an answer that is not of the contract, each other 5xx answer and a
 * refused state do not say if the change ran. They become the `unknown` failure.
 */
export function afterDispatch<T>(result: ApiResult<T>): ApiResult<T> {
	if (result.ok) return result;
	const { failure } = result;
	const proven =
		failure.kind === "session" ||
		(failure.kind === "refused" &&
			!STATE_REFUSALS.includes(failure.code) &&
			(failure.status < 500 || BEFORE_EFFECT_5XX.includes(failure.code)));
	return proven ? result : { ok: false, failure: { kind: "unknown" } };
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
 * each browser. Without it, a change of another tab can replace the state. The server then
 * refuses the change, and its result is `unknown`. `limits` bounds each wait of a change.
 */
export function createConsoleApi(
	fetcher: typeof fetch,
	locks: ChangeLocks | undefined = browserLocks(),
	limits: ChangeLimits = CHANGE_LIMITS,
): ConsoleApi {
	/**
	 * Send one request and read its result. A network error is the offline failure. With
	 * `limit`, the request stops after that many milliseconds, which is also the offline failure.
	 */
	const send = async <T>(
		path: string,
		init: RequestInit,
		schema: AnswerSchema<T>,
		limit?: number,
	): Promise<ApiResult<T>> => {
		const controller = limit === undefined ? null : new AbortController();
		const timer = controller
			? setTimeout(() => controller.abort(), limit)
			: undefined;
		try {
			return await readResult<T>(
				await fetcher(`${API_PREFIX}${path}`, {
					credentials: "same-origin",
					redirect: "manual",
					...(controller ? { signal: controller.signal } : {}),
					...init,
				}),
				schema,
			);
		} catch {
			return { ok: false, failure: { kind: "offline" } };
		} finally {
			clearTimeout(timer);
		}
	};
	/**
	 * Get a state, then send the change with it, one time. A failure of the state request is as
	 * it is: no change left the browser.
	 */
	const changeOnce = async <T>(
		path: string,
		body: unknown,
		schema: AnswerSchema<T>,
	): Promise<ApiResult<T>> => {
		const state = await send(
			"/csrf",
			{ method: "POST" },
			OwnerApiCsrfSchema,
			limits.stateTimeLimit,
		);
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
				limits.changeTimeLimit,
			),
		);
	};
	const waiting = new Set<() => void>();
	/**
	 * Run `work` while this browser holds the change lock. A lock that the browser refuses, or
	 * that another tab holds for the full wait, ends the change before it is sent.
	 */
	const underLock = async <T>(
		work: () => Promise<ApiResult<T>>,
	): Promise<ApiResult<T>> => {
		if (!locks) return work();
		const controller = new AbortController();
		let started = false;
		let outcome: ApiResult<T> | undefined;
		const notice = setTimeout(() => {
			for (const listener of waiting) listener();
		}, limits.waitNotice);
		const bound = setTimeout(() => controller.abort(), limits.lockWait);
		try {
			await locks.request(
				CHANGE_LOCK,
				{ signal: controller.signal },
				async () => {
					started = true;
					clearTimeout(notice);
					clearTimeout(bound);
					outcome = await work();
				},
			);
		} catch {
			// The result below says what happened.
		} finally {
			clearTimeout(notice);
			clearTimeout(bound);
		}
		if (outcome) return outcome;
		// Work that started and gave no result possibly sent the change.
		if (started) return { ok: false, failure: { kind: "unknown" } };
		return {
			ok: false,
			failure: {
				kind: "not_sent",
				reason: controller.signal.aborted ? "busy" : "lock",
			},
		};
	};
	let queue: Promise<unknown> = Promise.resolve();
	return {
		read: (path, schema, signal) => send(path, { signal }, schema),
		change: <T>(path: string, body: unknown, schema: AnswerSchema<T>) => {
			const run = queue.then(() =>
				underLock(() => changeOnce<T>(path, body, schema)),
			);
			queue = run;
			return run;
		},
		...(locks
			? {
					/** Keep one listener of the lock wait. */
					onWaiting: (listener: () => void) => {
						waiting.add(listener);
						return () => {
							waiting.delete(listener);
						};
					},
				}
			: {}),
	};
}
