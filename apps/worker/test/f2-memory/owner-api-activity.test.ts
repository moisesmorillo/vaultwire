import { env, runInDurableObject } from "cloudflare:test";
import {
	OwnerActivityDetailSchema,
	OwnerActivityPageSchema,
	OwnerApiErrorSchema,
} from "@vaultwire/protocol";
import type { ClientRegistryGateway } from "@worker/application/clients";
import type { Env } from "@worker/env";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { publishTextAt } from "@worker/infrastructure/sqlite/text-publication";
import {
	call,
	memoryEnv,
	ORIGIN,
	ownerAssertion,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { createOwnerHandler } from "@worker/transport/owner";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/**
 * Unix-millisecond time of the seeded rows. It is recent, because the retention alarm of the
 * Vault removes feed rows that are older than 30 days.
 */
const AT = Date.now() - 60_000;
/** Synthetic note path that no log line can hold. */
const SECRET_PATH = "Synthetic/private-plan.md";
/** Synthetic note text that no log line can hold. */
const SECRET_TEXT = "synthetic secret line\n";

/** Parse an error body and return its code. */
async function errorCode(response: Response): Promise<string> {
	return OwnerApiErrorSchema.parse(await response.json()).code;
}

/** Read one API route as the owner. */
async function get(bindings: Env, path: string): Promise<Response> {
	return call(bindings, `/owner/api/v1${path}`, {
		headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
	});
}

/**
 * Seed three changes in the Vault of `bindings`: a first write and a second write of
 * {@link SECRET_PATH} by a named client, then a write in another folder by the owner console.
 * Returns the sequences in order.
 */
async function seed(bindings: Env): Promise<number[]> {
	return await runInDurableObject(vaultOf(bindings), (_vault, state) => {
		const sql = state.storage.sql;
		sql.exec(
			"INSERT INTO client_generations (client_id, owner_subject, generation, name, created_at, last_seen_at, kind) VALUES ('client-a', 'synthetic-owner', 0, 'Synthetic device', ?, NULL, 'device')",
			AT,
		);
		const db = drizzle(state.storage, { schema: vaultSchema });
		/** Publish one text revision as the mutation path does, with its counters. */
		const put = (path: string, rev: number, text: string, origin: string) =>
			db.transaction(
				(tx) =>
					publishTextAt(
						tx,
						{ client_id: origin },
						path,
						text,
						`hash-${path}-${rev}`,
						new TextEncoder().encode(text).byteLength,
						AT + rev,
					).body.seq,
			);
		return [
			put(SECRET_PATH, 1, "first line\n", "client-a"),
			put(SECRET_PATH, 2, SECRET_TEXT, "client-a"),
			put("Other/note.md", 1, "other\n", "owner-console"),
		];
	});
}

/** Call an owner handler that uses fake gateways. */
async function direct(
	handler: ExportedHandler<Env>,
	path: string,
	bindings: Env = env,
): Promise<Response> {
	if (!handler.fetch) throw new Error("The owner handler has no fetch entry");
	return handler.fetch(
		new Request(`${ORIGIN}${path}`, {
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		}) as Request<unknown, IncomingRequestCfProperties>,
		bindings,
		{} as ExecutionContext,
	);
}

/** A registry that no activity route uses. */
const NO_REGISTRY = () => ({}) as unknown as ClientRegistryGateway;

describe("owner console API for activity", () => {
	it("refuses each read without a verified owner", async () => {
		const bindings = memoryEnv(env, false);
		await seed(bindings);
		for (const path of ["/activity", "/activity/1"]) {
			const response = await call(bindings, `/owner/api/v1${path}`);
			expect(response.status, path).toBe(401);
			expect(await errorCode(response)).toBe("unauthorized");
			expect(response.headers.get("set-cookie")).toBeNull();
			const forged = await call(bindings, `/owner/api/v1${path}`, {
				headers: { "Cf-Access-Jwt-Assertion": "forged" },
			});
			expect(forged.status, path).toBe(401);
		}
	});

	it("refuses each read on another host with 404", async () => {
		const handler = createOwnerHandler(
			NO_REGISTRY,
			undefined,
			undefined,
			undefined,
			undefined,
			() => ({
				readPage: async () => {
					throw new Error("the read must not run");
				},
				readDetail: async () => {
					throw new Error("the read must not run");
				},
			}),
		);
		for (const path of ["/activity", "/activity/1"]) {
			const response = await direct(handler, `/owner/api/v1${path}`, {
				...env,
				SERVICE_ORIGIN: "https://other.test",
			});
			expect(response.status, path).toBe(404);
			expect(await errorCode(response)).toBe("not_found");
		}
	});

	it("gives one page newest first, as text that no cache stores or transforms", async () => {
		const bindings = memoryEnv(env, false);
		const [first, second, third] = await seed(bindings);
		const response = await get(bindings, "/activity");
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe(
			"no-store, no-transform",
		);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(response.headers.get("set-cookie")).toBeNull();
		const page = OwnerActivityPageSchema.parse(await response.json());
		expect(page.next_before).toBeNull();
		expect(page.floor_reached).toBe(false);
		expect(
			page.entries.map(({ seq, path, origin, client }) => ({
				seq,
				path,
				origin,
				client,
			})),
		).toEqual([
			{
				seq: third,
				path: "Other/note.md",
				origin: "owner_console",
				client: null,
			},
			{
				seq: second,
				path: SECRET_PATH,
				origin: "client",
				client: { id: "client-a", name: "Synthetic device", kind: "device" },
			},
			{
				seq: first,
				path: SECRET_PATH,
				origin: "client",
				client: { id: "client-a", name: "Synthetic device", kind: "device" },
			},
		]);
	});

	it("applies the cursor, the limit and each filter of the query", async () => {
		const bindings = memoryEnv(env, false);
		const [first, second, third] = await seed(bindings);
		/** Sequences of the page that a query gives. */
		const seqs = async (query: string) => {
			const response = await get(bindings, `/activity?${query}`);
			expect(response.status, query).toBe(200);
			const page = OwnerActivityPageSchema.parse(await response.json());
			return { seqs: page.entries.map((entry) => entry.seq), page };
		};
		const limited = await seqs("limit=1");
		expect(limited.seqs).toEqual([third]);
		expect(limited.page.next_before).toBe(third);
		expect((await seqs(`limit=1&before=${third}`)).seqs).toEqual([second]);
		// The newer direction gives the oldest change above the cursor, and the next cursor.
		const newer = await seqs(`limit=1&after=${first}`);
		expect(newer.seqs).toEqual([second]);
		expect(newer.page.next_after).toBe(second);
		expect(limited.page.next_after).toBeNull();
		expect((await seqs("limit=100")).seqs).toEqual([third, second, first]);
		expect(
			(await get(bindings, `/activity?before=${third}&after=${first}`)).status,
		).toBe(400);
		expect((await get(bindings, "/activity?limit=101")).status).toBe(400);
		expect((await seqs("client=client-a")).seqs).toEqual([second, first]);
		expect((await seqs("client=owner-console")).seqs).toEqual([third]);
		expect((await seqs("path_prefix=Synthetic")).seqs).toEqual([second, first]);
		// A client ID has its own limit of 2,048 units, above the 512 units of the other filters.
		expect((await seqs(`client=${"c".repeat(2048)}`)).seqs).toEqual([]);
		expect(
			(await get(bindings, `/activity?client=${"c".repeat(2049)}`)).status,
		).toBe(400);
		expect((await seqs("path_prefix=sYNTHETIC")).seqs).toEqual([second, first]);
		expect((await seqs("query=note")).seqs).toEqual([third]);
		expect((await seqs(`query=${encodeURIComponent("%")}`)).seqs).toEqual([]);
		expect(
			(await seqs("query=plan&path_prefix=Synthetic&client=client-a&limit=50"))
				.seqs,
		).toEqual([second, first]);
	});

	it("refuses a query that is not of the contract with 400", async () => {
		const bindings = memoryEnv(env, false);
		await seed(bindings);
		for (const query of [
			"limit=0",
			"limit=101",
			"limit=abc",
			"before=0",
			"before=-3",
			"client=",
			"query=",
			`query=${"q".repeat(513)}`,
			"cursor=v1:0",
			"seq=1",
		]) {
			const response = await get(bindings, `/activity?${query}`);
			expect(response.status, query).toBe(400);
			expect(await errorCode(response)).toBe("invalid_form");
		}
	});

	it("refuses a repeated query name, and each query name on one change, before the read", async () => {
		const reads: string[] = [];
		const handler = createOwnerHandler(
			NO_REGISTRY,
			undefined,
			undefined,
			undefined,
			undefined,
			() => ({
				readPage: async () => {
					reads.push("page");
					return { entries: [], next_before: null, floor_reached: false };
				},
				readDetail: async () => {
					reads.push("detail");
					return null;
				},
			}),
		);
		for (const path of [
			"/activity?limit=1&limit=0",
			"/activity?limit=1&limit=1",
			"/activity?query=a&query=b",
			"/activity?client=client-a&client=client-b",
			"/activity?before=9&limit=2&before=9",
			"/activity?path_prefix=a&path_prefix=b",
			"/activity?__proto__=1",
			"/activity/1?unknown=1",
			"/activity/1?limit=1",
			"/activity/1?seq=2",
			"/activity/1?=",
		]) {
			const response = await direct(handler, `/owner/api/v1${path}`);
			expect(response.status, path).toBe(400);
			expect(await errorCode(response)).toBe("invalid_form");
		}
		expect(reads).toEqual([]);
		// A query without a pair is no query.
		expect((await direct(handler, "/owner/api/v1/activity?")).status).toBe(200);
		expect((await direct(handler, "/owner/api/v1/activity/1?")).status).toBe(
			404,
		);
		expect(reads).toEqual(["page", "detail"]);
	});

	it("refuses a NUL character in a filter, on the route and in the Vault", async () => {
		const bindings = memoryEnv(env, false);
		await seed(bindings);
		for (const query of [
			"query=%00plan",
			"query=plan%00",
			"path_prefix=%00",
			"path_prefix=Synthetic%00",
		]) {
			const response = await get(bindings, `/activity?${query}`);
			expect(response.status, query).toBe(400);
			expect(await errorCode(response)).toBe("invalid_form");
		}
		const refused = await runInDurableObject(
			vaultOf(bindings),
			async (vault) => {
				const outcomes: string[] = [];
				for (const filter of [
					{ query: "\u0000plan" },
					{ path_prefix: "\u0000" },
				])
					outcomes.push(
						await vault
							.readOwnerActivity("synthetic-owner", { limit: 50, ...filter })
							.then(
								() => "answered",
								() => "refused",
							),
					);
				return outcomes;
			},
		);
		expect(refused).toEqual(["refused", "refused"]);
	});

	it("matches a long filter and a filter of wildcard characters as plain text", async () => {
		const bindings = memoryEnv(env, false);
		const folder = `Carpeta de s\u00edntesis ${"\u00f1".repeat(19)}`;
		const marks = `${"_".repeat(25)}${"%".repeat(25)}`;
		const paths = [
			`${folder}/Nota.md`,
			`${marks}/b.md`,
			`${"p".repeat(509)}.md`,
		];
		await runInDurableObject(vaultOf(bindings), (_vault, state) => {
			const db = drizzle(state.storage, { schema: vaultSchema });
			paths.forEach((path, index) => {
				db.transaction((tx) =>
					publishTextAt(
						tx,
						{ client_id: "client-a" },
						path,
						"text\n",
						`hash-${index}`,
						5,
						AT + index,
					),
				);
			});
		});
		/** Paths of the page that a query gives. */
		const found = async (query: string) => {
			const response = await get(bindings, `/activity?${query}`);
			expect(response.status, query).toBe(200);
			return OwnerActivityPageSchema.parse(await response.json()).entries.map(
				(entry) => entry.path,
			);
		};
		const text = encodeURIComponent;
		expect(await found(`path_prefix=${text(folder)}`)).toEqual([paths[0]]);
		expect(await found(`path_prefix=${text(folder.toUpperCase())}`)).toEqual(
			[],
		);
		expect(await found(`query=${text(`${folder}/nota`)}`)).toEqual([paths[0]]);
		expect(await found(`path_prefix=${text(marks)}`)).toEqual([paths[1]]);
		expect(await found(`query=${text(marks)}`)).toEqual([paths[1]]);
		expect(await found(`query=${text(paths[2] ?? "")}`)).toEqual([paths[2]]);
		expect(await found(`query=${"q".repeat(512)}`)).toEqual([]);
		expect(await found(`path_prefix=${"q".repeat(512)}`)).toEqual([]);
	});

	it("marks each error answer as text that no cache stores or transforms", async () => {
		const bindings = memoryEnv(env, false);
		await seed(bindings);
		/** Status and cache rule of one answer. */
		const facts = (response: Response) => [
			response.status,
			response.headers.get("cache-control"),
			response.headers.get("x-content-type-options"),
		];
		const rule = "no-store, no-transform";
		for (const path of ["/activity", "/activity/1"]) {
			expect(facts(await call(bindings, `/owner/api/v1${path}`)), path).toEqual(
				[401, rule, "nosniff"],
			);
			expect(
				facts(
					await direct(createOwnerHandler(NO_REGISTRY), `/owner/api/v1${path}`),
				),
				path,
			).toEqual([503, rule, "nosniff"]);
			expect(
				facts(
					await direct(
						createOwnerHandler(NO_REGISTRY),
						`/owner/api/v1${path}`,
						{
							...env,
							SERVICE_ORIGIN: "https://other.test",
						},
					),
				),
				path,
			).toEqual([404, rule, "nosniff"]);
		}
		expect(facts(await get(bindings, "/activity?limit=0"))).toEqual([
			400,
			rule,
			"nosniff",
		]);
		expect(facts(await get(bindings, "/activity/1?x=1"))).toEqual([
			400,
			rule,
			"nosniff",
		]);
		expect(facts(await get(bindings, "/activity/9999"))).toEqual([
			404,
			rule,
			"nosniff",
		]);
		const refusing = createOwnerHandler(
			NO_REGISTRY,
			undefined,
			undefined,
			undefined,
			undefined,
			() => ({ readPage: async () => null, readDetail: async () => null }),
		);
		expect(facts(await direct(refusing, "/owner/api/v1/activity"))).toEqual([
			403,
			rule,
			"nosniff",
		]);
	});

	it("gives one change with the texts of its diff", async () => {
		const bindings = memoryEnv(env, false);
		const [, second] = await seed(bindings);
		const response = await get(bindings, `/activity/${second}`);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe(
			"no-store, no-transform",
		);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("set-cookie")).toBeNull();
		const detail = OwnerActivityDetailSchema.parse(await response.json());
		expect(detail.entry).toMatchObject({ seq: second, path: SECRET_PATH });
		expect(detail.diff).toEqual({
			state: "text",
			before: "first line\n",
			after: SECRET_TEXT,
		});
	});

	it("answers 404 for a sequence that the feed does not hold or that is not a sequence", async () => {
		const bindings = memoryEnv(env, false);
		await seed(bindings);
		for (const seq of ["9999", "0", "abc", "1.5", "-1", "1e3", "01"]) {
			const response = await get(bindings, `/activity/${seq}`);
			expect(response.status, seq).toBe(404);
			expect(await errorCode(response)).toBe("not_found");
			expect(response.headers.get("cache-control")).toBe(
				"no-store, no-transform",
			);
		}
		expect((await get(bindings, "/activity/1/extra")).status).toBe(404);
	});

	it("answers 503 without the gateway and when the Vault fails, and 403 when the Vault refuses the subject", async () => {
		const absent = createOwnerHandler(NO_REGISTRY);
		for (const path of ["/activity", "/activity/1"]) {
			const response = await direct(absent, `/owner/api/v1${path}`);
			expect(response.status, path).toBe(503);
			expect(await errorCode(response)).toBe("unavailable");
		}
		const refusing = createOwnerHandler(
			NO_REGISTRY,
			undefined,
			undefined,
			undefined,
			undefined,
			() => ({ readPage: async () => null, readDetail: async () => null }),
		);
		const page = await direct(refusing, "/owner/api/v1/activity");
		expect(page.status).toBe(403);
		expect(await errorCode(page)).toBe("forbidden");
		// For one change, a refused subject and an absent sequence are the same answer.
		expect((await direct(refusing, "/owner/api/v1/activity/1")).status).toBe(
			404,
		);
		const failing = createOwnerHandler(
			NO_REGISTRY,
			undefined,
			undefined,
			undefined,
			undefined,
			() => ({
				readPage: async () => {
					throw new Error(SECRET_PATH);
				},
				readDetail: async () => ({ entry: {}, diff: { state: "unknown" } }),
			}),
		);
		for (const path of ["/activity", "/activity/1"]) {
			const response = await direct(failing, `/owner/api/v1${path}`);
			expect(response.status, path).toBe(503);
			expect(await response.text()).not.toContain("Synthetic");
		}
	});

	it("writes no log line with a path or a text", async () => {
		const bindings = memoryEnv(env, false);
		const [, second] = await seed(bindings);
		const spies = (["log", "info", "warn", "error", "debug"] as const).map(
			(level) => vi.spyOn(console, level).mockImplementation(() => undefined),
		);
		for (const path of [
			"/activity",
			"/activity?path_prefix=Synthetic&query=private",
			`/activity/${second}`,
			"/activity/9999",
			`/activity?query=${"q".repeat(600)}`,
		])
			await get(bindings, path);
		const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
		for (const secret of ["Synthetic", "private-plan", "synthetic secret"])
			expect(logged).not.toContain(secret);
	});

	it("changes no row of the feed or of the revisions", async () => {
		const bindings = memoryEnv(env, false);
		const [, second] = await seed(bindings);
		/** Every feed row and revision row as one text. */
		const dump = () =>
			runInDurableObject(vaultOf(bindings), (_vault, state) =>
				JSON.stringify([
					state.storage.sql.exec("SELECT * FROM changes").toArray(),
					state.storage.sql.exec("SELECT * FROM revisions").toArray(),
					state.storage.sql.exec("SELECT * FROM files").toArray(),
				]),
			);
		const before = await dump();
		await get(bindings, "/activity?limit=2");
		await get(bindings, `/activity/${second}`);
		expect(await dump()).toBe(before);
	});
});
