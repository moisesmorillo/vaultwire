import { createConsoleApi } from "@console/api";
import { describe, expect, it } from "vitest";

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
	return { seen, api: createConsoleApi(fetcher as typeof fetch) };
}

describe("console API client", () => {
	it("reads JSON from the API prefix with the session cookie and without a redirect", async () => {
		const { api, seen } = server(() => json({ clients: [] }));
		expect(await api.read("/clients?cursor=a")).toEqual({
			ok: true,
			data: { clients: [] },
		});
		expect(seen[0]?.url).toBe("/owner/api/v1/clients?cursor=a");
		expect(seen[0]?.init.credentials).toBe("same-origin");
		expect(seen[0]?.init.redirect).toBe("manual");
		expect(seen[0]?.init.method).toBeUndefined();
	});

	it("gets a new state before each change and sends it in the header", async () => {
		const { api, seen } = server((entry, index) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: `state-${index}` })
				: json({ ok: true }),
		);
		expect(await api.change("/clients/a/rename", { name: "New" })).toEqual({
			ok: true,
			data: { ok: true },
		});
		await api.change("/exports", {});
		expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([
			"POST /owner/api/v1/csrf",
			"POST /owner/api/v1/clients/a/rename",
			"POST /owner/api/v1/csrf",
			"POST /owner/api/v1/exports",
		]);
		const headers = new Headers(seen[1]?.init.headers);
		expect(headers.get("x-vaultwire-csrf")).toBe("state-0");
		expect(headers.get("content-type")).toBe("application/json");
		expect(seen[1]?.init.body).toBe('{"name":"New"}');
		expect(new Headers(seen[3]?.init.headers).get("x-vaultwire-csrf")).toBe(
			"state-2",
		);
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
				? json({ csrf: "s" })
				: json({ ok: true });
		};
		const api = createConsoleApi(fetcher as typeof fetch);
		const first = api.change("/first", {});
		const second = api.change("/second", {});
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
		let changes = 0;
		const { api, seen } = server((entry) => {
			if (entry.url.endsWith("/csrf")) return json({ csrf: "s" });
			changes += 1;
			return changes === 1
				? json({ code: "csrf_rejected", message: "Invalid CSRF" }, 403)
				: json({ ok: true });
		});
		expect(await api.change("/blob-gc", {})).toEqual({
			ok: true,
			data: { ok: true },
		});
		expect(seen).toHaveLength(4);
	});

	it("reports a second state refusal and does not try again", async () => {
		const { api, seen } = server((entry) =>
			entry.url.endsWith("/csrf")
				? json({ csrf: "s" })
				: json({ code: "csrf_rejected", message: "Invalid CSRF" }, 403),
		);
		expect(await api.change("/blob-gc", {})).toEqual({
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
				? json({ csrf: "s" })
				: json(
						{ code: "import_capacity", message: "Stopped", limit: "files" },
						507,
					),
		);
		expect(await api.change("/memory/import/publish", {})).toEqual({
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
		expect(await api.read("/blob-gc")).toEqual({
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
		expect(await unauthorized.api.read("/session")).toEqual({
			ok: false,
			failure: { kind: "session" },
		});
		const redirected = server(() =>
			Object.defineProperty(new Response(null), "type", {
				value: "opaqueredirect",
			}),
		);
		expect(await redirected.api.read("/session")).toEqual({
			ok: false,
			failure: { kind: "session" },
		});
		const state = server(() =>
			json({ code: "unauthorized", message: "U" }, 401),
		);
		expect(await state.api.change("/exports", {})).toEqual({
			ok: false,
			failure: { kind: "session" },
		});
		expect(state.seen).toHaveLength(1);
	});

	it("reports a network failure as offline and sends no change without a state", async () => {
		const { api, seen } = server(() => new TypeError("Failed to fetch"));
		expect(await api.read("/clients")).toEqual({
			ok: false,
			failure: { kind: "offline" },
		});
		expect(await api.change("/exports", {})).toEqual({
			ok: false,
			failure: { kind: "offline" },
		});
		expect(seen).toHaveLength(2);
	});

	it("reports an answer that is not the API as unexpected", async () => {
		const html = server(
			() =>
				new Response("<html>", { headers: { "content-type": "text/html" } }),
		);
		expect(await html.api.read("/clients")).toEqual({
			ok: false,
			failure: { kind: "unexpected", status: 200 },
		});
		const bad = server(() => json(["no"], 500));
		expect(await bad.api.read("/clients")).toEqual({
			ok: false,
			failure: { kind: "unexpected", status: 500 },
		});
	});
});
