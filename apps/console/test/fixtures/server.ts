/**
 * A fake owner API for the console tests. It answers from a table of synthetic data and records
 * each request, so a test can change an answer and read what the application sent.
 * @packageDocumentation
 */
import {
	type AnswerSchema,
	type ApiFailure,
	type ApiResult,
	afterDispatch,
	type ConsoleApi,
} from "@console/api";
import {
	activityDetail,
	activityPage,
	blobGc,
	clients,
	exportResult,
	exportsView,
	grants,
	historyOf,
	importView,
	measurements,
	memory,
	records,
	session,
} from "@console/test-fixtures/data";

/** What an answer function gives: data or a result, now or later. */
type Given = ApiResult<unknown> | object | Promise<ApiResult<unknown> | object>;

/** One answer: data, or a function that gets the request body and gives data or a result. */
export type Answer = object | ((body: unknown, path: string) => Given);

/** One change that the application sent. */
export interface SentChange {
	/** Path after the API prefix. */
	path: string;
	/** JSON body of the change. */
	body: unknown;
}

/** The fake API and its controls. */
export interface FakeServer {
	/** API client for the application. */
	api: ConsoleApi;
	/** Paths of the reads, in order. */
	reads: string[];
	/** The changes, in order. */
	changes: SentChange[];
	/** Set the answer of a read path. The path can omit its query. */
	onRead(path: string, answer: Answer): void;
	/** Set the answer of a change path. */
	onChange(path: string, answer: Answer): void;
	/**
	 * Make each request fail in one way before it leaves the browser, or stop that with `null`.
	 * A change then fails as when its state request fails: the change itself is not sent.
	 */
	failAll(failure: ApiFailure | null): void;
}

/** Make a failed result. */
export function failed(failure: ApiFailure): ApiResult<never> {
	return { ok: false, failure };
}

/** Make a refusal result with a code and a status. */
export function refused(
	code: string,
	status = 409,
	extra: { message?: string; limit?: string } = {},
): ApiResult<never> {
	return failed({
		kind: "refused",
		status,
		code: code as never,
		message: extra.message ?? `Server text for ${code}`,
		...(extra.limit ? { limit: extra.limit } : {}),
	});
}

/**
 * Give a result: the value when it is one already, else the value as data. Data must have the
 * shape of the API contract, as the real client checks it. A fixture that the schema refuses
 * throws, so a test never passes with data that the server cannot send.
 */
function toResult<T>(
	value: object,
	schema: AnswerSchema<T>,
	path: string,
): ApiResult<T> {
	if ("ok" in value && value.ok === false && "failure" in value)
		return value as ApiResult<T>;
	const data =
		"ok" in value && value.ok === true && "data" in value ? value.data : value;
	const parsed = schema.safeParse(data);
	if (!parsed.success)
		throw new Error(
			`The answer of ${path} does not match its API schema: ${JSON.stringify(
				(parsed as { error?: { issues?: unknown } }).error?.issues,
			)}`,
		);
	return { ok: true, data: parsed.data };
}

/** Answer of a client change. The outer object marks a result, so the data is `{ ok: true }`. */
const DONE = { ok: true, data: { ok: true } } as const;

/** Default answer of each change that has its own result shape. */
const DEFAULT_CHANGES: Readonly<Record<string, object>> = {
	"/memory/actions": { owner_revision: 8 },
	"/exports": exportResult(),
	"/blob-gc": blobGc().status,
};

/** Make a fake API with synthetic data for each read of the console. */
export function fakeServer(): FakeServer {
	const reads = new Map<string, Answer>([
		["/session", session()],
		["/clients", clients()],
		["/activity", activityPage()],
		["/measurements", measurements()],
		["/measurements/history", (_body, path) => historyOf(path)],
		["/exports", exportsView()],
		["/blob-gc", blobGc()],
		["/memory", memory()],
		["/memory/records", records()],
		["/memory/import", importView()],
	]);
	const changes = new Map<string, Answer>();
	let failure: ApiFailure | null = null;
	const server: FakeServer = {
		reads: [],
		changes: [],
		api: {
			/**
			 * Answer a read from the table. A grants path gives the grants of its client, and an
			 * activity path with a sequence gives the detail of that change.
			 */
			async read<T>(path: string, schema: AnswerSchema<T>) {
				server.reads.push(path);
				if (failure) return failed(failure);
				const bare = path.split("?")[0] ?? path;
				const answer = reads.get(path) ?? reads.get(bare);
				const grantsOf = /^\/clients\/([^/]+)\/grants$/.exec(bare);
				const changeOf = /^\/activity\/(\d+)$/.exec(bare);
				const value =
					answer ??
					(grantsOf?.[1]
						? grants(decodeURIComponent(grantsOf[1]))
						: changeOf?.[1]
							? activityDetail(Number(changeOf[1]))
							: null);
				if (value === null) return refused("not_found", 404);
				return toResult<T>(
					typeof value === "function" ? await value(null, path) : value,
					schema,
					path,
				);
			},
			/** Record a change and answer from the table. The default answer is `{ ok: true }`. */
			async change<T>(path: string, body: unknown, schema: AnswerSchema<T>) {
				server.changes.push({ path, body });
				if (failure) return failed(failure);
				const answer = changes.get(path) ?? DEFAULT_CHANGES[path] ?? DONE;
				// An answer of the table arrives after the change left the browser, as in the client.
				return afterDispatch(
					toResult<T>(
						typeof answer === "function" ? await answer(body, path) : answer,
						schema,
						path,
					),
				);
			},
		},
		/** Replace the answer of one read path. */
		onRead(path, answer) {
			reads.set(path, answer);
		},
		/** Replace the answer of one change path. */
		onChange(path, answer) {
			changes.set(path, answer);
		},
		/** Fail each request, or stop the failure. */
		failAll(next) {
			failure = next;
		},
	};
	return server;
}

/** A gate for one answer: the request stays open until the test opens the gate. */
export interface Gate {
	/** Answer function to give to `onRead` or `onChange`. */
	answer(): Promise<object>;
	/** Let the request end with this data or result. */
	open(value: object): void;
}

/** Make a gate that holds one request open. */
export function gate(): Gate {
	/** End the held request. The promise below sets the real function. */
	let release: (value: object) => void = () => undefined;
	const held = new Promise<object>((resolve) => {
		release = resolve;
	});
	return { answer: () => held, open: (value) => release(value) };
}

/** A check that accepts each body, for a test that reads a fixture through the fake API. */
export const ANY_ANSWER: AnswerSchema<object> = {
	safeParse: (value) => ({ success: true, data: value as object }),
};
