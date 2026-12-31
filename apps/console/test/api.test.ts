import {
	API_PREFIX,
	type ApiResult,
	CHANGE_LOCK,
	type ChangeLocks,
	CSRF_HEADER,
	createConsoleApi,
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
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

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
			{ ...PAGE, extra: true },
			null,
			"text",
		]) {
			const { api } = server(() => json(body));
			expect(await api.read("/clients", ListClientsResultSchema)).toEqual({
				ok: false,
				failure: { kind: "unexpected", status: 200 },
			});
		}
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
		).toEqual({ ok: false, failure: { kind: "unexpected", status: 200 } });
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

	it("tries a change one more time when another tab replaced the state", async () => {
		for (const [code, schema, done] of [
			["csrf_rejected", OwnerApiDoneSchema, { ok: true }],
			["form_used", OwnerApiRecordsDeletedSchema, { deleted: 1 }],
			[
				"import_form_used",
				OwnerApiImportResultSchema,
				{
					counts: {
						published_project: 1,
						published_general: 0,
						duplicate: 0,
						retired: 0,
						discarded: 0,
					},
				},
			],
		] as const) {
			let changes = 0;
			const { api, seen } = server((entry) => {
				if (entry.url.endsWith("/csrf")) return json({ csrf: state() });
				changes += 1;
				return changes === 1
					? json({ code, message: "The state is not valid" }, 403)
					: json(done);
			});
			expect(await api.change("/change", {}, schema as never), code).toEqual({
				ok: true,
				data: done,
			});
			expect(seen).toHaveLength(4);
		}
	});

	it("reports a second state refusal and does not try again", async () => {
		const { api, seen } = server((entry) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: state() })
				: json({ code: "csrf_rejected", message: "Invalid CSRF" }, 403),
		);
		expect(await api.change("/blob-gc", {}, OwnerApiDoneSchema)).toEqual({
			ok: false,
			failure: {
				kind: "refused",
				status: 403,
				code: "csrf_rejected",
				message: "Invalid CSRF",
			},
		});
		expect(seen).toHaveLength(4);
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
		/** Run `work` after each earlier holder ended. */
		request<T>(name: string, work: () => Promise<T>): Promise<T> {
			names.push(name);
			const run = line.then(work);
			line = run.catch(() => undefined);
			return run;
		},
	};
}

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

	it("without the lock, sends each change at most two times and loses none without a report", async () => {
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
		// The two tabs replaced the state of each other: the trace has one refusal or more.
		expect(browser.steps).toContain("A change refused");
		for (const tab of ["A", "B"]) {
			const sent = browser.steps.filter((step) =>
				step.startsWith(`${tab} change`),
			);
			expect(sent.length).toBeLessThanOrEqual(2);
		}
		// Each change ran one time, or its tab got the refusal that says that nothing changed.
		results.forEach((result, index) => {
			const path = index === 0 ? "A/clients/a/rename" : "B/clients/b/rename";
			const ran = browser.done.filter((entry) => entry === path).length;
			if (result.ok) expect(ran).toBe(1);
			else {
				expect(ran).toBe(0);
				expect(result.failure).toMatchObject({
					kind: "refused",
					code: "csrf_rejected",
				});
			}
		});
		expect(results.some((result) => result.ok)).toBe(true);
	});
});
