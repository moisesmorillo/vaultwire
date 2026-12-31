import {
	API_PREFIX,
	type ApiResult,
	CHANGE_LOCK,
	type ChangeLocks,
	CSRF_HEADER,
	createConsoleApi,
	parseAnswer,
} from "@console/api";
import {
	ListClientsResultSchema,
	OWNER_API_CSRF_HEADER,
	OWNER_API_PREFIX,
	OwnerApiBlobGcSchema,
	OwnerApiDoneSchema,
	OwnerApiImportResultSchema,
	OwnerApiRecordsDeletedSchema,
	OwnerApiSessionSchema,
	OwnerPreferencesSchema,
} from "@vaultwire/protocol";
import { describe, expect, it, vi } from "vitest";

/** A CSRF state as the server gives it. `index` makes each one different. */
function state(index = 0): string {
	return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

/** An empty client page. */
const PAGE = { clients: [], next_cursor: null };

/** One request that the fake server received. */
interface Seen {
	/** Path and query of the request. */
	url: string;
	/** Request options that the client sent. */
	init: RequestInit;
}

/** Build a JSON response with a status. */
function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json; charset=utf-8" },
	});
}

/** Make a fetch double that records each request and answers from `answer`. */
function server(answer: (seen: Seen, index: number) => Response | Error) {
	const seen: Seen[] = [];
	/** Record the request, then answer or throw. */
	const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
		const entry = { url: String(url), init: init ?? {} };
		seen.push(entry);
		const result = answer(entry, seen.length - 1);
		if (result instanceof Error) throw result;
		return result;
	};
	return { seen, api: createConsoleApi(fetcher as typeof fetch, undefined) };
}

describe("console API client", () => {
	it("uses the route prefix and the state header of the protocol package", () => {
		expect(API_PREFIX).toBe(OWNER_API_PREFIX);
		expect(CSRF_HEADER).toBe(OWNER_API_CSRF_HEADER);
	});

	it("reads JSON from the API prefix with the session cookie and without a redirect", async () => {
		const { api, seen } = server(() => json(PAGE));
		expect(
			await api.read("/clients?cursor=a", ListClientsResultSchema),
		).toEqual({ ok: true, data: PAGE });
		expect(seen[0]?.url).toBe("/owner/api/v1/clients?cursor=a");
		expect(seen[0]?.init.credentials).toBe("same-origin");
		expect(seen[0]?.init.redirect).toBe("manual");
		expect(seen[0]?.init.method).toBeUndefined();
	});

	it("gives the stop signal of a read to the request", async () => {
		const { api, seen } = server(() => json(PAGE));
		const controller = new AbortController();
		await api.read("/clients", ListClientsResultSchema, controller.signal);
		expect(seen[0]?.init.signal).toBe(controller.signal);
	});

	it("refuses a success body that does not have the shape of the contract", async () => {
		for (const body of [
			{ clients: [] },
			{ clients: [{ client_id: "a" }], next_cursor: null },
			{ clients: "none", next_cursor: null, extra: true },
			null,
			"text",
		]) {
			const { api } = server(() => json(body));
			// The server answered with JSON of another contract: the versions differ.
			expect(await api.read("/clients", ListClientsResultSchema)).toEqual({
				ok: false,
				failure: { kind: "mismatch", status: 200 },
			});
		}
	});

	it("accepts a field that the schema does not know and drops it", async () => {
		const session = {
			service: { host: "service.test", worker_version: "1.2.3" },
			memory_enabled: true,
		};
		const known = OwnerApiSessionSchema.safeParse(session);
		// The fixture is a valid session. The test is about the added fields only.
		expect(known.success).toBe(true);
		const { api } = server(() =>
			json({
				service: { ...session.service, region: "synthetic" },
				memory_enabled: true,
				added_later: [1, 2],
			}),
		);
		expect(await api.read("/session", OwnerApiSessionSchema)).toEqual({
			ok: true,
			data: session,
		});
		const nested = server(() =>
			json({
				clients: [],
				next_cursor: null,
				paging: { total: 0 },
			}),
		);
		expect(await nested.api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: true,
			data: PAGE,
		});
		// A known field keeps its strict check next to an unknown field.
		expect(
			parseAnswer(OwnerApiSessionSchema, {
				...session,
				memory_enabled: "yes",
				more: 1,
			}),
		).toBeNull();
		expect(parseAnswer(OwnerApiDoneSchema, { ok: true, receipt: "r" })).toEqual(
			{ data: { ok: true } },
		);
	});

	it("reports an error code that the contract does not have as a version difference", async () => {
		const { api } = server(() =>
			json({ code: "quota_exceeded", message: "A newer refusal" }, 409),
		);
		expect(await api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: false,
			failure: { kind: "mismatch", status: 409 },
		});
	});

	it("gets a new state before each change and sends it in the header", async () => {
		const { api, seen } = server((entry, index) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: state(index) })
				: json({ ok: true }),
		);
		expect(
			await api.change(
				"/clients/a/rename",
				{ name: "New" },
				OwnerApiDoneSchema,
			),
		).toEqual({ ok: true, data: { ok: true } });
		await api.change("/clients/a/revoke", {}, OwnerApiDoneSchema);
		expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([
			"POST /owner/api/v1/csrf",
			"POST /owner/api/v1/clients/a/rename",
			"POST /owner/api/v1/csrf",
			"POST /owner/api/v1/clients/a/revoke",
		]);
		const headers = new Headers(seen[1]?.init.headers);
		expect(headers.get("x-vaultwire-csrf")).toBe(state(0));
		expect(headers.get("content-type")).toBe("application/json");
		expect(seen[1]?.init.body).toBe('{"name":"New"}');
		expect(new Headers(seen[3]?.init.headers).get("x-vaultwire-csrf")).toBe(
			state(2),
		);
	});

	it("sends no change when the state answer is not a state", async () => {
		const { api, seen } = server(() => json({ csrf: "not-a-uuid" }));
		expect(
			await api.change("/clients/a/revoke", {}, OwnerApiDoneSchema),
		).toEqual({ ok: false, failure: { kind: "mismatch", status: 200 } });
		expect(seen).toHaveLength(1);
	});

	it("runs changes one after the other, because the server keeps one state for a browser", async () => {
		const order: string[] = [];
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		/** Record the path. The first change waits for the gate. */
		const fetcher = async (url: string | URL | Request) => {
			order.push(String(url));
			if (String(url).endsWith("/first")) await gate;
			return String(url).endsWith("/csrf")
				? json({ csrf: state() })
				: json({ ok: true });
		};
		const api = createConsoleApi(fetcher as typeof fetch, undefined);
		const first = api.change("/first", {}, OwnerApiDoneSchema);
		const second = api.change("/second", {}, OwnerApiDoneSchema);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(order).toEqual(["/owner/api/v1/csrf", "/owner/api/v1/first"]);
		release?.();
		await Promise.all([first, second]);
		expect(order).toEqual([
			"/owner/api/v1/csrf",
			"/owner/api/v1/first",
			"/owner/api/v1/csrf",
			"/owner/api/v1/second",
		]);
	});

	it("never sends a change a second time after a refused state, and reports an unknown result", async () => {
		// The browser can send a request again after its connection dropped. The server then
		// refuses the used state, although the first request ran. The refusal proves nothing.
		for (const [path, code] of [
			["/exports", "csrf_rejected"],
			["/blob-gc", "csrf_rejected"],
			["/clients/a/remove", "csrf_rejected"],
			["/memory/records/delete", "form_used"],
			["/memory/import/publish", "import_form_used"],
		] as const) {
			const { api, seen } = server((entry) =>
				entry.url.endsWith("/csrf")
					? json({ csrf: state() })
					: json({ code, message: "The state is not valid" }, 403),
			);
			expect(await api.change(path, {}, OwnerApiDoneSchema), path).toEqual({
				ok: false,
				failure: { kind: "unknown" },
			});
			expect(
				seen.map((entry) => entry.url),
				path,
			).toEqual(["/owner/api/v1/csrf", `/owner/api/v1${path}`]);
		}
	});

	it("reports a refusal with its code, message and limit", async () => {
		const { api } = server((entry) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: state() })
				: json(
						{ code: "import_capacity", message: "Stopped", limit: "files" },
						507,
					),
		);
		expect(
			await api.change(
				"/memory/import/publish",
				{},
				OwnerApiImportResultSchema,
			),
		).toEqual({
			ok: false,
			failure: {
				kind: "refused",
				status: 507,
				code: "import_capacity",
				message: "Stopped",
				limit: "files",
			},
		});
	});

	it("keeps the current preferences of a stale revision refusal", async () => {
		const current = {
			revision: 7,
			theme: "argus",
			language: "es",
			time_zone: "Asia/Kolkata",
		};
		const { api, seen } = server((entry) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: state() })
				: json(
						{
							code: "stale_revision",
							message: "The preferences changed",
							preferences: current,
						},
						412,
					),
		);
		expect(
			await api.change(
				"/preferences",
				{ revision: 4, theme: "nova", language: "es", time_zone: null },
				OwnerPreferencesSchema,
			),
		).toEqual({
			ok: false,
			failure: {
				kind: "refused",
				status: 412,
				code: "stale_revision",
				message: "The preferences changed",
				preferences: current,
			},
		});
		// One state request and one change: the client sends no second change.
		expect(seen).toHaveLength(2);
	});

	it("reports the blob collection outage that has its own body", async () => {
		const { api } = server(() =>
			json({ kind: "blob_gc_unavailable", retry_after_seconds: 1 }, 503),
		);
		expect(await api.read("/blob-gc", OwnerApiBlobGcSchema)).toEqual({
			ok: false,
			failure: {
				kind: "refused",
				status: 503,
				code: "blob_gc_unavailable",
				message: "",
			},
		});
	});

	it("reports an ended session for a 401 and for an Access redirect", async () => {
		const unauthorized = server(() =>
			json({ code: "unauthorized", message: "Unauthorized" }, 401),
		);
		expect(
			await unauthorized.api.read("/session", OwnerApiSessionSchema),
		).toEqual({ ok: false, failure: { kind: "session" } });
		const redirected = server(() =>
			Object.defineProperty(new Response(null), "type", {
				value: "opaqueredirect",
			}),
		);
		expect(
			await redirected.api.read("/session", OwnerApiSessionSchema),
		).toEqual({ ok: false, failure: { kind: "session" } });
		const ended = server(() =>
			json({ code: "unauthorized", message: "U" }, 401),
		);
		expect(await ended.api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: { kind: "session" },
		});
		expect(ended.seen).toHaveLength(1);
	});

	it("reports a network failure before the change as offline, and sends no change", async () => {
		const { api, seen } = server(() => new TypeError("Failed to fetch"));
		expect(await api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: false,
			failure: { kind: "offline" },
		});
		// The state request failed, so no change left the browser.
		expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: { kind: "offline" },
		});
		expect(seen).toHaveLength(2);
	});

	it("reports an unknown result when no refusal answers a change that left the browser", async () => {
		const answers: [string, () => Response | Error][] = [
			["network failure", () => new TypeError("Failed to fetch")],
			[
				"gateway page",
				() =>
					new Response("<html>", {
						status: 502,
						headers: { "content-type": "text/html" },
					}),
			],
			[
				"general outage",
				() =>
					json({ code: "unavailable", message: "Service unavailable" }, 503),
			],
			[
				"outage with a code that the contract does not have",
				() => json({ code: "storage_degraded", message: "New" }, 503),
			],
			[
				"collection outage that can follow a committed batch",
				() =>
					json({ kind: "blob_gc_unavailable", retry_after_seconds: 1 }, 503),
			],
			[
				"5xx with a code that is a 4xx refusal in the contract",
				() => json({ code: "stale_revision", message: "Late" }, 500),
			],
			["success with another body", () => json({ done: "yes" })],
		];
		for (const [label, answer] of answers) {
			const { api, seen } = server((entry) =>
				entry.url.endsWith("/csrf") ? json({ csrf: state() }) : answer(),
			);
			expect(
				await api.change("/exports", {}, OwnerApiDoneSchema),
				label,
			).toEqual({ ok: false, failure: { kind: "unknown" } });
			// The client never sends the change a second time by itself.
			expect(seen, label).toHaveLength(2);
		}
	});

	it("keeps a refusal that comes from a check before the change", async () => {
		for (const [status, code] of [
			[503, "oauth_cleanup_unavailable"],
			[507, "import_capacity"],
			[412, "client_changed"],
			[409, "client_removal_blocked"],
			[412, "stale_revision"],
			[400, "invalid_form"],
		] as const) {
			const { api } = server((entry) =>
				entry.url.endsWith("/csrf")
					? json({ csrf: state() })
					: json({ code, message: "Refused" }, status),
			);
			const result = await api.change("/change", {}, OwnerApiDoneSchema);
			expect(result.ok ? null : result.failure, code).toMatchObject({
				kind: "refused",
				code,
			});
		}
	});

	it("reports an answer that is not the API as unexpected", async () => {
		const html = server(
			() =>
				new Response("<html>", { headers: { "content-type": "text/html" } }),
		);
		expect(await html.api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: false,
			failure: { kind: "unexpected", status: 200 },
		});
		const noCode = server(() => json({ error: "no" }, 500));
		expect(await noCode.api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: false,
			failure: { kind: "unexpected", status: 500 },
		});
		const bad = server(() => json(["no"], 500));
		expect(await bad.api.read("/clients", ListClientsResultSchema)).toEqual({
			ok: false,
			failure: { kind: "unexpected", status: 500 },
		});
	});
});

/**
 * A server double with the CSRF rule of the Worker: one state for a browser, a new state
 * replaces the earlier one, and a state works one time. `steps` records each request.
 */
function browserServer() {
	let current: string | null = null;
	let issued = 0;
	const steps: string[] = [];
	const done: string[] = [];
	/** Answer one request of the tab `tab`. */
	const fetchOf =
		(tab: string) =>
		async (url: string | URL | Request, init?: RequestInit) => {
			// Each request takes one turn, so the requests of two tabs can interleave.
			await new Promise((resolve) => setTimeout(resolve, 0));
			const path = String(url).slice(OWNER_API_PREFIX.length);
			if (path === "/csrf") {
				issued += 1;
				current = state(issued);
				steps.push(`${tab} state`);
				return json({ csrf: current });
			}
			const sent = new Headers(init?.headers).get(OWNER_API_CSRF_HEADER);
			const valid = sent !== null && sent === current;
			if (valid) current = null;
			steps.push(`${tab} change ${valid ? "ok" : "refused"}`);
			if (!valid)
				return json({ code: "csrf_rejected", message: "Invalid CSRF" }, 403);
			done.push(`${tab}${path}`);
			return json({ ok: true });
		};
	return { steps, done, fetchOf };
}

/** A lock manager double that two API clients share, as two tabs share the browser locks. */
function sharedLocks(): ChangeLocks & { names: string[] } {
	let line: Promise<unknown> = Promise.resolve();
	const names: string[] = [];
	return {
		names,
		/** Run `work` after each earlier holder ended. An abort during the wait rejects. */
		request(name, options, work) {
			names.push(name);
			const turn = line;
			const run = new Promise<void>((resolve, reject) => {
				/** Leave the line: the browser rejects the request and never runs the work. */
				const leave = () => reject(new DOMException("Aborted", "AbortError"));
				options.signal.addEventListener("abort", leave);
				void turn.then(() => {
					if (options.signal.aborted) return;
					options.signal.removeEventListener("abort", leave);
					work().then(resolve, reject);
				});
			});
			line = Promise.all([turn, run.catch(() => undefined)]);
			return run;
		},
	};
}

/** Short limits for a test of the waits. */
const FAST = {
	lockWait: 60,
	waitNotice: 15,
	stateTimeLimit: 40,
	changeTimeLimit: 40,
};

/** A fetch double that never answers and ends when the request stops, as fetch does. */
function hungFetch(seen: string[], hang: (url: string) => boolean) {
	return ((url: string | URL | Request, init?: RequestInit) => {
		seen.push(String(url));
		if (!hang(String(url)))
			return Promise.resolve(
				String(url).endsWith("/csrf")
					? json({ csrf: state() })
					: json({ ok: true }),
			);
		return new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(new DOMException("Aborted", "AbortError")),
			);
		});
	}) as typeof fetch;
}

describe("console API client limits", () => {
	it("reports a refused browser lock as a change that was not sent", async () => {
		for (const refuse of [
			() => Promise.reject(new DOMException("No lock", "SecurityError")),
			() => {
				throw new DOMException("No lock", "SecurityError");
			},
		]) {
			const seen: string[] = [];
			const api = createConsoleApi(
				hungFetch(seen, () => false),
				{ request: refuse },
				FAST,
			);
			expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
				ok: false,
				failure: { kind: "not_sent", reason: "lock" },
			});
			expect(seen).toEqual([]);
			// The next change of the tab is not behind the failed one.
			expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
				ok: false,
				failure: { kind: "not_sent", reason: "lock" },
			});
		}
	});

	it("sends a change without the browser lock when the browser has none", async () => {
		const seen: string[] = [];
		const api = createConsoleApi(
			hungFetch(seen, () => false),
			undefined,
			FAST,
		);
		expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: true,
			data: { ok: true },
		});
		expect(api.onWaiting).toBeUndefined();
	});

	it("stops the wait for a change of another tab, says that it waits, and sends nothing", async () => {
		const locks = sharedLocks();
		const hungSeen: string[] = [];
		// The other tab holds the lock with a change request that never ends.
		const other = createConsoleApi(
			hungFetch(hungSeen, (url) => url.endsWith("/blob-gc")),
			locks,
			{ ...FAST, changeTimeLimit: 100_000 },
		);
		void other.change("/blob-gc", {}, OwnerApiDoneSchema);
		const seen: string[] = [];
		const api = createConsoleApi(
			hungFetch(seen, () => false),
			locks,
			FAST,
		);
		const waits = vi.fn();
		const remove = api.onWaiting?.(waits);
		const started = Date.now();
		expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: { kind: "not_sent", reason: "busy" },
		});
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(waits).toHaveBeenCalledTimes(1);
		expect(seen).toEqual([]);
		remove?.();
		await api.change("/exports", {}, OwnerApiDoneSchema);
		expect(waits).toHaveBeenCalledTimes(1);
	});

	it("does not say that it waits when the lock is free", async () => {
		const api = createConsoleApi(
			hungFetch([], () => false),
			sharedLocks(),
			FAST,
		);
		const waits = vi.fn();
		api.onWaiting?.(waits);
		await api.change("/exports", {}, OwnerApiDoneSchema);
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(waits).not.toHaveBeenCalled();
	});

	it("ends a state request that hangs as a failure before the change", async () => {
		const seen: string[] = [];
		const api = createConsoleApi(
			hungFetch(seen, (url) => url.endsWith("/csrf")),
			sharedLocks(),
			FAST,
		);
		expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: { kind: "offline" },
		});
		expect(seen).toEqual(["/owner/api/v1/csrf"]);
	});

	it("ends a change request that hangs with an unknown result and frees the lock", async () => {
		const locks = sharedLocks();
		const seen: string[] = [];
		const api = createConsoleApi(
			hungFetch(seen, (url) => url.endsWith("/exports")),
			locks,
			FAST,
		);
		// The change left the browser. The time limit does not say that nothing changed.
		expect(await api.change("/exports", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: { kind: "unknown" },
		});
		expect(seen).toHaveLength(2);
		const next = createConsoleApi(
			hungFetch([], () => false),
			locks,
			FAST,
		);
		expect(await next.change("/blob-gc", {}, OwnerApiDoneSchema)).toEqual({
			ok: true,
			data: { ok: true },
		});
	});
});

describe("console API client in two tabs of one browser", () => {
	it("puts the changes of both tabs in one line with the browser lock, so no state is replaced", async () => {
		const browser = browserServer();
		const locks = sharedLocks();
		const one = createConsoleApi(browser.fetchOf("A") as typeof fetch, locks);
		const two = createConsoleApi(browser.fetchOf("B") as typeof fetch, locks);
		const results = await Promise.all([
			one.change("/clients/a/rename", { name: "A" }, OwnerApiDoneSchema),
			two.change("/clients/b/rename", { name: "B" }, OwnerApiDoneSchema),
			one.change("/clients/c/revoke", {}, OwnerApiDoneSchema),
		]);
		expect(results.map((result) => result.ok)).toEqual([true, true, true]);
		expect(browser.steps).toEqual([
			"A state",
			"A change ok",
			"B state",
			"B change ok",
			"A state",
			"A change ok",
		]);
		expect(new Set(locks.names)).toEqual(new Set([CHANGE_LOCK]));
	});

	it("without the lock, sends each change one time and reports a replaced state as unknown", async () => {
		const browser = browserServer();
		const one = createConsoleApi(
			browser.fetchOf("A") as typeof fetch,
			undefined,
		);
		const two = createConsoleApi(
			browser.fetchOf("B") as typeof fetch,
			undefined,
		);
		const results: ApiResult<unknown>[] = await Promise.all([
			one.change("/clients/a/rename", { name: "A" }, OwnerApiDoneSchema),
			two.change("/clients/b/rename", { name: "B" }, OwnerApiDoneSchema),
		]);
		// The two tabs replaced the state of each other: the trace has one refusal.
		expect(browser.steps).toContain("A change refused");
		for (const tab of ["A", "B"])
			expect(
				browser.steps.filter((step) => step.startsWith(`${tab} change`)),
			).toHaveLength(1);
		// No change ran two times. A refused tab reads the facts again: it does not send again.
		results.forEach((result, index) => {
			const path = index === 0 ? "A/clients/a/rename" : "B/clients/b/rename";
			const ran = browser.done.filter((entry) => entry === path).length;
			if (result.ok) expect(ran).toBe(1);
			else {
				expect(ran).toBe(0);
				expect(result.failure).toEqual({ kind: "unknown" });
			}
		});
		expect(results.some((result) => result.ok)).toBe(true);
	});
});
