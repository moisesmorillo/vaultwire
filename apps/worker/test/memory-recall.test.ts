import {
	formatETag,
	type MemoryAuthorizationContext,
	type MemoryRecallRequest,
	MemoryRecallResultSchema,
} from "@vaultwire/protocol";
import { MemoryInFlight } from "@worker/application/memory-in-flight";
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";
import {
	type MemoryRecallReply,
	SqliteMemoryRecall,
} from "@worker/infrastructure/sqlite/memory-recall";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import {
	type FakeVectorIndex,
	fakeConceptVector,
	fakeSemantic,
} from "@worker/test-fixtures/memory-semantic-fakes";
import {
	TEXT_FIXTURE_EPOCH,
	type TextStoreFixture,
	testMemoryProjection,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";

/** Fixed server clock of the tests: 2026-12-13 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 13, 12);
/** Bound fixture project. */
const PROJECT = "a".repeat(32);
/** Another enrolled project. */
const OTHER = "b".repeat(32);
/** Display folder of the fixture project. */
const DISPLAY = "github.com/Org/Repo";
/** Verified identity of the fixture adapter. */
const ADAPTER: MemoryAuthorizationContext = {
	client_id: "client-a",
	grant_id: "grant-a",
	scopes: ["memory:capture", "memory:recall"],
};
/** Another epoch than the vault epoch. */
const OLD_EPOCH = "f".repeat(32);

/** Canonical UUIDv7 memory ID number `n`. */
function id(n: number): string {
	return `0193b8a2-7c4e-7d10-8f00-${n.toString(16).padStart(12, "0")}`;
}

/** Seed the bound project, another project, the alias, the enrollment and the grant. */
function seedBinding(
	fixture: TextStoreFixture,
	options: {
		role?: "adapter" | "recall" | "importer";
		projectState?: "active" | "suspended";
		aliasState?: "active" | "withdrawn";
	} = {},
): void {
	const sql = fixture.storage.sql;
	sql.exec(
		"INSERT INTO memory_projects VALUES (?, ?, ?, 1, 1)",
		PROJECT,
		DISPLAY,
		options.projectState ?? "active",
	);
	sql.exec(
		"INSERT INTO memory_projects VALUES (?, 'github.com/org/other', 'active', 1, 1)",
		OTHER,
	);
	sql.exec(
		"INSERT INTO memory_aliases VALUES ('github.com/org/repo', ?, ?, ?, 1, 1, NULL)",
		PROJECT,
		DISPLAY,
		options.aliasState ?? "active",
	);
	const role = options.role ?? "adapter";
	sql.exec(
		"INSERT INTO memory_enrollments VALUES ('consent-a', ?, 'owner', ?, ?, ?, ?, 1)",
		ADAPTER.client_id,
		role,
		role === "importer" ? null : PROJECT,
		role === "importer" ? null : "github.com/org/repo",
		role === "importer" ? null : 1,
	);
	sql.exec(
		"INSERT INTO memory_grants VALUES (?, ?, 'consent-a', 1, NULL)",
		ADAPTER.grant_id,
		ADAPTER.client_id,
	);
}

/** Insert one registry row directly, as the projection would write it. */
function seedRow(
	fixture: TextStoreFixture,
	input: {
		n: number;
		scope?: string;
		epoch?: string;
		rev?: number;
		condition: string;
		conclusion: string;
	},
): void {
	fixture.storage.sql.exec(
		"INSERT INTO memory_registry (scope, memory_id, path, epoch, rev, kind, condition, conclusion, updated_at) VALUES (?, ?, ?, ?, ?, 'convention', ?, ?, 1)",
		input.scope ?? PROJECT,
		id(input.n),
		`Agents/Memory/_pilot/x/${id(input.n)}.md`,
		input.epoch ?? TEXT_FIXTURE_EPOCH,
		input.rev ?? 1,
		input.condition,
		input.conclusion,
	);
}

/** Valid recall request. Each test changes what it needs. */
function request(
	overrides: Partial<MemoryRecallRequest> = {},
): MemoryRecallRequest {
	return {
		query: "tests",
		session: "session-0001",
		turn: 1,
		...overrides,
	};
}

/** Recall store of one fixture with a mutable clock. */
function recallStore(
	fixture: TextStoreFixture,
	clock: { now: number } = { now: NOW },
	projection = fixture.projection,
	inFlight = new MemoryInFlight(),
): SqliteMemoryRecall {
	return new SqliteMemoryRecall(fixture.storage, {
		projection,
		now: () => clock.now,
		inFlight,
	});
}

/** Body of a successful reply checked against the result schema, or fail the test. */
function result(reply: MemoryRecallReply) {
	if (reply.status !== 200) throw new Error(JSON.stringify(reply));
	return MemoryRecallResultSchema.parse(reply.body);
}

/** Memory IDs of a successful reply, in order. */
function ids(reply: MemoryRecallReply): string[] {
	return result(reply).snippets.map((snippet) => snippet.memory_id);
}

/** Count rows of one table. */
function rows(fixture: TextStoreFixture, table: string): number {
	return fixture.storage.sql
		.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
		.one().n;
}

/** Run the projection reconcile until it reports no more work, so coverage is complete. */
function settleProjection(fixture: TextStoreFixture): void {
	const db = drizzle(fixture.storage, { schema: vaultSchema });
	for (let batch = 0; batch < 32; batch += 1) {
		const more = db.transaction((tx) =>
			fixture.projection.reconcileBatch(tx, {
				hasMemoryRoom: () => true,
				keepsMemoryRows: () => true,
			}),
		);
		if (!more) break;
	}
	expect(db.transaction((tx) => fixture.projection.needsReconcile(tx))).toBe(
		false,
	);
}

/** Run one test with a bound adapter and the fixed clock. */
async function withRecall(
	assert: (fixture: TextStoreFixture) => Promise<void> | void,
	binding: Parameters<typeof seedBinding>[1] = {},
): Promise<void> {
	await withTextStore(async (fixture) => {
		fixture.setNow(NOW);
		seedBinding(fixture, binding);
		await assert(fixture);
	});
}

describe("memory recall scope and ranking", () => {
	it("returns the bound project and general rows with the live ETag", async () => {
		await withRecall(async (fixture) => {
			seedRow(fixture, {
				n: 1,
				rev: 3,
				condition: "When tests run",
				conclusion: "Run all.",
			});
			seedRow(fixture, {
				n: 2,
				scope: MEMORY_GENERAL_SCOPE,
				condition: "When tests fail",
				conclusion: "Read the log.",
			});
			const body = result(
				await recallStore(fixture).recall(ADAPTER, request(), true),
			);
			expect(body).toMatchObject({
				epoch: TEXT_FIXTURE_EPOCH,
				semantic_coverage: "disabled",
			});
			expect(body.snippets).toEqual([
				{
					memory_id: id(1),
					scope: "project",
					scope_label: DISPLAY,
					etag: formatETag(TEXT_FIXTURE_EPOCH, 3),
					condition: "When tests run",
					conclusion: "Run all.",
				},
				{
					memory_id: id(2),
					scope: "general",
					scope_label: "general",
					etag: formatETag(TEXT_FIXTURE_EPOCH, 1),
					condition: "When tests fail",
					conclusion: "Read the log.",
				},
			]);
		});
	});

	it("never returns a row of another project or another epoch", async () => {
		await withRecall(async (fixture) => {
			seedRow(fixture, {
				n: 1,
				scope: OTHER,
				condition: "When tests run",
				conclusion: "Other.",
			});
			seedRow(fixture, {
				n: 2,
				epoch: OLD_EPOCH,
				condition: "When tests run",
				conclusion: "Old epoch.",
			});
			expect(
				ids(await recallStore(fixture).recall(ADAPTER, request(), true)),
			).toEqual([]);
		});
	});

	it("filters by scope before the limit", async () => {
		await withRecall(async (fixture) => {
			for (let n = 1; n <= 256; n += 1)
				seedRow(fixture, {
					n,
					scope: OTHER,
					condition: "When tests run",
					conclusion: "Other.",
				});
			seedRow(fixture, {
				n: 999,
				condition: "When tests run",
				conclusion: "Mine.",
			});
			expect(
				ids(await recallStore(fixture).recall(ADAPTER, request(), true)),
			).toEqual([id(999)]);
		});
	});

	it("reads at most 128 rows per scope, so the total stays at 256", async () => {
		await withRecall(async (fixture) => {
			for (let n = 1; n <= 129; n += 1) {
				seedRow(fixture, {
					n,
					condition: n === 129 ? "When OAB-129 changes" : "When docs change",
					conclusion: "Project.",
				});
				seedRow(fixture, {
					n: 1000 + n,
					scope: "general",
					condition: n === 129 ? "When OAB-1129 changes" : "When docs change",
					conclusion: "General.",
				});
			}
			const store = recallStore(fixture);
			expect(
				ids(await store.recall(ADAPTER, request({ query: "OAB-129" }), true)),
			).toEqual([]);
			expect(
				ids(
					await store.recall(
						ADAPTER,
						request({ query: "OAB-1129", turn: 2 }),
						true,
					),
				),
			).toEqual([]);
		});
	});

	it("returns zero snippets and still counts the recall when nothing matches", async () => {
		await withRecall(async (fixture) => {
			seedRow(fixture, {
				n: 1,
				condition: "When tests run",
				conclusion: "Run.",
			});
			const reply = await recallStore(fixture).recall(
				ADAPTER,
				request({ query: "database" }),
				true,
			);
			expect(result(reply).snippets).toEqual([]);
			expect(rows(fixture, "memory_recall_window")).toBe(1);
		});
	});

	it("ranks a single exact identifier match first", async () => {
		await withRecall(async (fixture) => {
			seedRow(fixture, {
				n: 1,
				condition: "When tests run often",
				conclusion: "Run tests.",
			});
			seedRow(fixture, {
				n: 2,
				condition: "When TS2345 appears",
				conclusion: "Fix types.",
			});
			expect(
				ids(
					await recallStore(fixture).recall(
						ADAPTER,
						request({ query: "TS2345 tests often" }),
						true,
					),
				),
			).toEqual([id(2), id(1)]);
		});
	});
});

describe("memory recall coverage", () => {
	it("reports partial while the projection needs reconcile, then complete", async () => {
		await withRecall(async (fixture) => {
			fixture.storage.sql.exec(
				"DELETE FROM meta WHERE key = 'memory_projection'",
			);
			expect(
				result(await recallStore(fixture).recall(ADAPTER, request(), true))
					.coverage,
			).toBe("partial");
			settleProjection(fixture);
			expect(
				result(
					await recallStore(fixture).recall(
						ADAPTER,
						request({ turn: 2 }),
						true,
					),
				).coverage,
			).toBe("complete");
		});
	});
});

describe("memory recall admission", () => {
	it("admits one automatic and two deliberate recalls per turn", async () => {
		await withRecall(async (fixture) => {
			const store = recallStore(fixture);
			expect(
				(await store.recall(ADAPTER, request({ budget_ms: 550 }), true)).status,
			).toBe(200);
			expect(
				await store.recall(ADAPTER, request({ budget_ms: 550 }), true),
			).toMatchObject({
				status: 429,
				body: { error: "capped" },
			});
			expect((await store.recall(ADAPTER, request(), true)).status).toBe(200);
			expect((await store.recall(ADAPTER, request(), true)).status).toBe(200);
			expect((await store.recall(ADAPTER, request(), true)).status).toBe(429);
			expect(
				(await store.recall(ADAPTER, request({ turn: 2 }), true)).status,
			).toBe(200);
			expect(
				(await store.recall(ADAPTER, request({ turn: 1 }), true)).status,
			).toBe(429);
		});
	});

	it("gives work recalls an allowance of their own", async () => {
		await withRecall(async (fixture) => {
			const store = recallStore(fixture);
			/** Status of one recall with `overrides`. */
			const status = async (overrides: Partial<MemoryRecallRequest>) =>
				(await store.recall(ADAPTER, request(overrides), true)).status;
			expect(await status({ budget_ms: 550 })).toBe(200);
			expect(await status({ kind: "work" })).toBe(200);
			expect(await status({ kind: "work" })).toBe(200);
			expect(await status({ kind: "work" })).toBe(429);
			expect(await status({})).toBe(200);
			expect(await status({})).toBe(200);
			expect(await status({})).toBe(429);
			expect(await status({ budget_ms: 550 })).toBe(429);
			expect(await status({ kind: "work", turn: 2 })).toBe(200);
			expect(
				fixture.storage.sql
					.exec(
						"SELECT turn, turn_automatic, turn_deliberate, total FROM memory_recall_sessions",
					)
					.toArray(),
			).toEqual([{ turn: 2, turn_automatic: 2, turn_deliberate: 0, total: 6 }]);
		});
	});

	it("serves a session with one recall each minute without an end", async () => {
		await withRecall(async (fixture) => {
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			for (let turn = 1; turn <= 200; turn += 1) {
				clock.now += 61_000;
				expect(
					(await store.recall(ADAPTER, request({ turn }), true)).status,
				).toBe(200);
			}
		});
	});

	it("refuses a session that uses all places, and gives them back over time", async () => {
		await withRecall(async (fixture) => {
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			let turn = 0;
			/** Status of one automatic recall in a new turn, `ms` later. */
			const after = async (ms: number) => {
				clock.now += ms;
				turn += 1;
				const reply = await store.recall(
					ADAPTER,
					request({ turn, budget_ms: 550 }),
					true,
				);
				return reply.status;
			};
			// One recall each 1.1 seconds stays below the limit of the grant.
			let admitted = 0;
			while ((await after(1_100)) === 200) admitted += 1;
			// 60 places, and two that came back in these 68 seconds.
			expect(admitted).toBe(62);
			expect(await after(30_000)).toBe(200);
			expect(await after(1_000)).toBe(429);
		});
	});

	it("gives places back to a session that an older Worker filled", async () => {
		await withRecall(async (fixture) => {
			fixture.storage.sql.exec(
				"INSERT INTO memory_recall_sessions VALUES (?, 'session-0001', 60, 1, 2, 60, ?)",
				ADAPTER.grant_id,
				NOW - 29_000,
			);
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			const next = request({ turn: 61, budget_ms: 550 });
			expect((await store.recall(ADAPTER, next, true)).status).toBe(429);
			clock.now += 1_000;
			expect((await store.recall(ADAPTER, next, true)).status).toBe(200);
		});
	});

	it("allows 60 recalls per grant in 60 seconds across sessions, then slides", async () => {
		await withRecall(async (fixture) => {
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			for (let n = 0; n < 60; n += 1)
				expect(
					(
						await store.recall(
							ADAPTER,
							request({ session: `session-${String(n).padStart(4, "0")}` }),
							true,
						)
					).status,
				).toBe(200);
			const next = request({ session: "session-next" });
			expect((await store.recall(ADAPTER, next, true)).status).toBe(429);
			clock.now += 60_001;
			expect((await store.recall(ADAPTER, next, true)).status).toBe(200);
			expect(rows(fixture, "memory_recall_window")).toBe(1);
		});
	});

	it("drops a window row exactly 60,000 ms old and keeps one 59,999 ms old", async () => {
		await withRecall(async (fixture) => {
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			for (let n = 0; n < 60; n += 1)
				await store.recall(
					ADAPTER,
					request({ session: `session-${String(n).padStart(4, "0")}` }),
					true,
				);
			const next = request({ session: "session-next" });
			clock.now = NOW + 59_999;
			expect((await store.recall(ADAPTER, next, true)).status).toBe(429);
			expect(rows(fixture, "memory_recall_window")).toBe(60);
			clock.now = NOW + 60_000;
			expect((await store.recall(ADAPTER, next, true)).status).toBe(200);
			expect(rows(fixture, "memory_recall_window")).toBe(1);
		});
	});

	it("denies a recall at once while eight reads are in flight, and counts nothing", async () => {
		await withRecall(async (fixture) => {
			const inFlight = new MemoryInFlight();
			const first = inFlight.tryAcquire("read");
			for (let n = 1; n < 8; n += 1) inFlight.tryAcquire("read");
			const store = recallStore(
				fixture,
				{ now: NOW },
				fixture.projection,
				inFlight,
			);
			expect(await store.recall(ADAPTER, request(), true)).toMatchObject({
				status: 429,
				body: { error: "admission_limited" },
			});
			expect(rows(fixture, "memory_recall_sessions")).toBe(0);
			expect(rows(fixture, "memory_recall_window")).toBe(0);
			first?.();
			expect((await store.recall(ADAPTER, request(), true)).status).toBe(200);
			expect(inFlight.tryAcquire("read")).not.toBeNull();
		});
	});

	it("does not count a refused recall", async () => {
		await withRecall(async (fixture) => {
			const store = recallStore(fixture);
			fixture.storage.sql.exec(
				"INSERT INTO memory_recall_window (grant_id, at) VALUES (?, ?)",
				ADAPTER.grant_id,
				NOW - 120_000,
			);
			await store.recall(ADAPTER, request({ budget_ms: 550 }), true);
			expect(rows(fixture, "memory_recall_window")).toBe(1);
			fixture.storage.sql.exec(
				"INSERT INTO memory_recall_window (grant_id, at) VALUES (?, ?)",
				ADAPTER.grant_id,
				NOW - 120_000,
			);
			expect(
				(await store.recall(ADAPTER, request({ budget_ms: 550 }), true)).status,
			).toBe(429);
			expect(rows(fixture, "memory_recall_window")).toBe(2);
			expect(
				fixture.storage.sql
					.exec("SELECT total FROM memory_recall_sessions")
					.one().total,
			).toBe(1);
		});
	});
});

describe("memory recall MCP sessions", () => {
	it("counts MCP calls as deliberate in one session per grant and UTC hour", async () => {
		await withRecall(async (fixture) => {
			const clock = { now: NOW };
			const store = recallStore(fixture, clock);
			for (let n = 0; n < 5; n += 1) {
				clock.now += 1_001;
				expect((await store.recallForMcp(ADAPTER, "tests", true)).status).toBe(
					200,
				);
			}
			expect(
				fixture.storage.sql
					.exec(
						"SELECT session_id, turn_automatic, turn_deliberate, total FROM memory_recall_sessions",
					)
					.toArray(),
			).toEqual([
				{
					session_id: "mcp:2026-12-13T12",
					turn_automatic: 0,
					turn_deliberate: 5,
					total: 5,
				},
			]);
		});
	});
});

describe("memory recall authority", () => {
	it.each([
		["a revoked grant", "revoked", 401],
		["an unbound grant", "unbound", 403],
	] as const)("refuses %s before any count", async (_name, code, status) => {
		await withRecall(async (fixture) => {
			if (code === "revoked")
				fixture.storage.sql.exec(
					"INSERT INTO revoked_grants VALUES (?, 1)",
					ADAPTER.grant_id,
				);
			else fixture.storage.sql.exec("DELETE FROM memory_grants");
			expect(
				await recallStore(fixture).recall(ADAPTER, request(), true),
			).toMatchObject({ status, body: { error: code } });
			expect(rows(fixture, "memory_recall_window")).toBe(0);
			expect(rows(fixture, "memory_recall_sessions")).toBe(0);
		});
	});

	it("refuses a token without memory:recall and an importer", async () => {
		await withRecall(async (fixture) => {
			expect(
				await recallStore(fixture).recall(
					{ ...ADAPTER, scopes: ["memory:capture"] },
					request(),
					true,
				),
			).toMatchObject({ status: 403, body: { error: "forbidden_scope" } });
		});
		await withRecall(
			async (fixture) => {
				expect(
					await recallStore(fixture).recall(
						{ ...ADAPTER, scopes: ["memory:recall"] },
						request(),
						true,
					),
				).toMatchObject({ status: 403, body: { error: "forbidden_scope" } });
			},
			{ role: "importer" },
		);
	});

	it("refuses a grant whose recall the owner turned off", async () => {
		await withRecall(async (fixture) => {
			expect(
				await recallStore(fixture).recall(ADAPTER, request(), false),
			).toMatchObject({ status: 403, body: { error: "grant_disabled" } });
			expect(rows(fixture, "memory_recall_window")).toBe(0);
		});
	});

	it("refuses a suspended project and a withdrawn alias", async () => {
		await withRecall(
			async (fixture) => {
				expect(
					await recallStore(fixture).recall(ADAPTER, request(), true),
				).toMatchObject({ status: 403, body: { error: "unbound" } });
			},
			{ projectState: "suspended" },
		);
		await withRecall(
			async (fixture) => {
				expect(
					await recallStore(fixture).recall(ADAPTER, request(), true),
				).toMatchObject({ status: 403, body: { error: "binding_mismatch" } });
			},
			{ aliasState: "withdrawn" },
		);
	});

	it("refuses unbound without a count when the vault epoch is missing", async () => {
		await withRecall(async (fixture) => {
			fixture.storage.sql.exec("DELETE FROM meta WHERE key = 'epoch'");
			expect(
				await recallStore(fixture).recall(ADAPTER, request(), true),
			).toMatchObject({ status: 403, body: { error: "unbound" } });
			expect(rows(fixture, "memory_recall_sessions")).toBe(0);
			expect(rows(fixture, "memory_recall_window")).toBe(0);
		});
	});

	it("refuses with memory_disabled when memory is off and reads no row", async () => {
		await withRecall(async (fixture) => {
			seedRow(fixture, {
				n: 1,
				condition: "When tests run",
				conclusion: "Run.",
			});
			const off = testMemoryProjection(() => NOW, false);
			expect(
				await recallStore(fixture, { now: NOW }, off).recall(
					ADAPTER,
					request(),
					true,
				),
			).toMatchObject({ status: 404, body: { error: "memory_disabled" } });
			expect(rows(fixture, "memory_recall_window")).toBe(0);
		});
	});
});

/** Set the owner semantic budget in recalls per UTC day and month. */
function setBudget(fixture: TextStoreFixture, daily = 100, monthly = 1000) {
	fixture.storage.sql.exec(
		"INSERT INTO memory_semantic_budget VALUES (1, ?, ?, 1) ON CONFLICT(singleton) DO UPDATE SET daily_recalls = excluded.daily_recalls, monthly_recalls = excluded.monthly_recalls",
		daily,
		monthly,
	);
}

/** Store the fake vector of registry row `n` in its namespace, at `rev` and `epoch`. */
function indexRow(
	index: FakeVectorIndex,
	input: {
		n: number;
		text: string;
		scope?: string;
		rev?: number;
		epoch?: string;
	},
): void {
	index.put(
		input.scope ?? PROJECT,
		`vector-${input.n}`,
		fakeConceptVector(input.text),
		{
			memory_id: id(input.n),
			rev: input.rev ?? 1,
			epoch: input.epoch ?? TEXT_FIXTURE_EPOCH,
		},
	);
}

/** Hybrid recall store of one fixture with fake semantic ports and a fixed clock. */
function hybridStore(
	fixture: TextStoreFixture,
	semantic: ReturnType<typeof fakeSemantic> | null,
	inFlight = new MemoryInFlight(),
): SqliteMemoryRecall {
	return new SqliteMemoryRecall(fixture.storage, {
		projection: fixture.projection,
		now: () => NOW,
		inFlight,
		semantic: semantic?.ports ?? null,
		instanceId: "instance-a",
	});
}

/** Successful hybrid result: memory IDs and the semantic coverage. */
async function hybrid(reply: Promise<MemoryRecallReply> | MemoryRecallReply) {
	const body = result(await reply);
	return {
		ids: body.snippets.map((snippet) => snippet.memory_id),
		semantic: body.semantic_coverage,
	};
}

/** Count of external call rows, by state. */
function callRows(fixture: TextStoreFixture, state: string): number {
	return rows(fixture, `memory_external_calls WHERE state = '${state}'`);
}

describe("hybrid memory recall", () => {
	/** One English fact on tests in the project and one on deploys in general. */
	function seedFacts(
		fixture: TextStoreFixture,
		semantic: ReturnType<typeof fakeSemantic>,
	) {
		seedRow(fixture, {
			n: 1,
			condition: "When tests run",
			conclusion: "Use the runtime.",
		});
		seedRow(fixture, {
			n: 2,
			scope: MEMORY_GENERAL_SCOPE,
			condition: "When a deploy starts",
			conclusion: "Check the release.",
		});
		indexRow(semantic.index, { n: 1, text: "When tests run" });
		indexRow(semantic.index, {
			n: 2,
			scope: MEMORY_GENERAL_SCOPE,
			text: "When a deploy starts",
		});
	}

	it("finds an English fact for a Spanish query through the semantic path", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "pruebas" }),
						true,
					),
				),
			).toEqual({ ids: [id(1)], semantic: "complete" });
			expect(semantic.embedder.calls).toEqual([["pruebas"]]);
			expect(
				callRows(fixture, "active") + callRows(fixture, "unconfirmed"),
			).toBe(0);
		});
	});

	it("still ranks a single exact identifier match first", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			seedRow(fixture, {
				n: 3,
				condition: "When TS2345 appears",
				conclusion: "Fix the type.",
			});
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "TS2345 pruebas" }),
						true,
					),
				),
			).toEqual({ ids: [id(3), id(1)], semantic: "complete" });
		});
	});

	it("never returns a stale revision, another epoch or another project", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedRow(fixture, {
				n: 1,
				rev: 2,
				condition: "When tests run",
				conclusion: "Rev 2.",
			});
			seedRow(fixture, {
				n: 4,
				scope: OTHER,
				condition: "When tests run",
				conclusion: "Other.",
			});
			indexRow(semantic.index, { n: 1, text: "tests", rev: 1 });
			indexRow(semantic.index, {
				n: 1,
				text: "tests",
				rev: 2,
				epoch: "f".repeat(32),
			});
			indexRow(semantic.index, { n: 4, text: "tests" });
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "pruebas" }),
						true,
					),
				),
			).toEqual({ ids: [], semantic: "complete" });
		});
	});

	it("reports project_only when the general query misses the deadline", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.index.queryBehavior.set(MEMORY_GENERAL_SCOPE, { mode: "never" });
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "pruebas despliegue", budget_ms: 250 }),
						true,
					),
				),
			).toEqual({ ids: [id(1)], semantic: "project_only" });
			expect(callRows(fixture, "unconfirmed")).toBe(1);
		});
	});

	it("reports general_only when the project query fails", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.index.queryBehavior.set(PROJECT, { mode: "fail" });
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "pruebas despliegue" }),
						true,
					),
				),
			).toEqual({ ids: [id(2)], semantic: "general_only" });
			expect(callRows(fixture, "unconfirmed")).toBe(0);
		});
	});

	it("returns literal results with unavailable when the embedder is slow", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.embedder.behavior = { delayMs: 400 };
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "tests run pruebas", budget_ms: 250 }),
						true,
					),
				),
			).toEqual({ ids: [id(1)], semantic: "unavailable" });
			expect(callRows(fixture, "unconfirmed")).toBe(1);
			expect(semantic.index.calls).toEqual([]);
		});
	});

	it("reports unavailable when both queries miss the deadline", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.index.defaultQueryBehavior = { mode: "never" };
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "pruebas", budget_ms: 250 }),
						true,
					),
				),
			).toEqual({ ids: [], semantic: "unavailable" });
			expect(callRows(fixture, "unconfirmed")).toBe(2);
		});
	});

	it("makes no external call below a 150 ms deadline, without bindings or budget", async () => {
		await withRecall(async (fixture) => {
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			setBudget(fixture, 0, 0);
			const store = hybridStore(fixture, semantic);
			expect(
				(
					await hybrid(
						store.recall(ADAPTER, request({ query: "pruebas", turn: 1 }), true),
					)
				).semantic,
			).toBe("disabled");
			setBudget(fixture);
			expect(
				(
					await hybrid(
						store.recall(
							ADAPTER,
							request({ query: "pruebas", turn: 2, budget_ms: 200 }),
							true,
						),
					)
				).semantic,
			).toBe("unavailable");
			expect(
				(
					await hybrid(
						hybridStore(fixture, null).recall(
							ADAPTER,
							request({ turn: 3 }),
							true,
						),
					)
				).semantic,
			).toBe("disabled");
			expect(semantic.embedder.calls).toEqual([]);
			expect(rows(fixture, "memory_semantic_use")).toBe(0);
		});
	});

	it("falls back to literal recall when the default budget is spent and no owner row exists", async () => {
		await withRecall(async (fixture) => {
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			const store = hybridStore(fixture, semantic);
			expect(rows(fixture, "memory_semantic_budget")).toBe(0);
			expect(
				await hybrid(
					store.recall(ADAPTER, request({ query: "pruebas", turn: 1 }), true),
				),
			).toEqual({ ids: [id(1)], semantic: "complete" });
			fixture.storage.sql.exec(
				"UPDATE memory_semantic_use SET recalls = 1000 WHERE period LIKE 'day:%'",
			);
			expect(
				await hybrid(
					store.recall(ADAPTER, request({ query: "tests", turn: 2 }), true),
				),
			).toEqual({ ids: [id(1)], semantic: "unavailable" });
			expect(semantic.embedder.calls).toHaveLength(1);
		});
	});

	/** Seed row `n` with a fact on tests and its local vector, without an index vector. */
	function seedLocal(
		fixture: TextStoreFixture,
		input: {
			n: number;
			scope?: string;
			rev?: number;
			epoch?: string;
			modelGeneration?: number;
			values?: number[];
		},
	) {
		seedRow(fixture, {
			n: input.n,
			scope: input.scope,
			condition: "When tests run",
			conclusion: "Use the runtime.",
		});
		fixture.storage.sql.exec(
			"INSERT INTO memory_local_vectors VALUES (?, ?, ?, ?, ?, ?, ?)",
			input.scope ?? PROJECT,
			id(input.n),
			`local-${input.n}`,
			input.epoch ?? TEXT_FIXTURE_EPOCH,
			input.rev ?? 1,
			input.modelGeneration ?? 1,
			Float32Array.from(input.values ?? fakeConceptVector("tests")).buffer,
		);
	}

	/** Seed one record without a vector in both scopes, so neither scope is complete. */
	function seedUnindexed(fixture: TextStoreFixture) {
		for (const [n, scope] of [PROJECT, MEMORY_GENERAL_SCOPE].entries())
			seedRow(fixture, {
				n: 90 + n,
				scope,
				condition: "When the cache is cold",
				conclusion: "Warm it.",
			});
	}

	/** Recall of "pruebas" on `fixture` with `semantic`. */
	function recallPruebas(
		fixture: TextStoreFixture,
		semantic: ReturnType<typeof fakeSemantic>,
	) {
		return hybridStore(fixture, semantic).recall(
			ADAPTER,
			request({ query: "pruebas" }),
			true,
		);
	}

	it("finds local vectors of the bound project and general memory only", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			seedLocal(fixture, { n: 1 });
			seedLocal(fixture, { n: 2, scope: MEMORY_GENERAL_SCOPE });
			seedLocal(fixture, { n: 3, scope: "b".repeat(32) });
			const { ids } = await hybrid(recallPruebas(fixture, fakeSemantic()));
			expect([...ids].sort()).toEqual([id(1), id(2)]);
		});
	});

	it.each([
		["another revision", { rev: 2 }],
		["another epoch", { epoch: "fedcba9876543210fedcba9876543210" }],
		["another model generation", { modelGeneration: 2 }],
		[
			"a score below the threshold",
			{
				values: fakeConceptVector("tests").map((value, index) =>
					index === 1 ? Math.sqrt(1 - 0.49 ** 2) : value * 0.49,
				),
			},
		],
	])("ignores a local vector of %s", async (_case, input) => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			seedLocal(fixture, { n: 1, ...input });
			expect(await hybrid(recallPruebas(fixture, fakeSemantic()))).toEqual({
				ids: [],
				semantic: "complete",
			});
		});
	});

	it("returns a record in both lists once, with the rank of its best score", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedLocal(fixture, { n: 1 });
			indexRow(semantic.index, { n: 1, text: "tests cache deploy" });
			seedRow(fixture, {
				n: 2,
				condition: "When the cache is cold",
				conclusion: "Warm it.",
			});
			indexRow(semantic.index, { n: 2, text: "tests cache" });
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1), id(2)],
				semantic: "complete",
			});
		});
	});

	it("keeps a local hit when both index queries fail, and still reports unavailable", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.defaultQueryBehavior = { mode: "fail" };
			seedLocal(fixture, { n: 1 });
			seedUnindexed(fixture);
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1)],
				semantic: "unavailable",
			});
		});
	});

	it("uses no local vector when the query embedding is late", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.embedder.behavior = { mode: "never" };
			seedLocal(fixture, { n: 1 });
			const reply = hybridStore(fixture, semantic).recall(
				ADAPTER,
				request({ query: "pruebas", budget_ms: 260 }),
				true,
			);
			expect(await hybrid(reply)).toEqual({ ids: [], semantic: "unavailable" });
		});
	});

	it("continues with the index when the local vectors cannot be read", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			fixture.storage.sql.exec("DROP TABLE memory_local_vectors");
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1)],
				semantic: "complete",
			});
		});
	});

	it("gives no local hit to a grant revoked, or a record deleted, while the index answers", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.defaultQueryBehavior = { delayMs: 250 };
			seedLocal(fixture, { n: 1 });
			seedUnindexed(fixture);
			const deleted = recallPruebas(fixture, semantic);
			await vi.waitFor(() => expect(semantic.index.calls).toHaveLength(2));
			fixture.storage.sql.exec("DELETE FROM memory_registry");
			expect((await hybrid(deleted)).ids).toEqual([]);
		});
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.defaultQueryBehavior = { delayMs: 250 };
			seedLocal(fixture, { n: 1 });
			seedUnindexed(fixture);
			const revoked = recallPruebas(fixture, semantic);
			await vi.waitFor(() => expect(semantic.index.calls).toHaveLength(2));
			fixture.storage.sql.exec(
				"INSERT INTO revoked_grants (grant_id, at) VALUES (?, 1)",
				ADAPTER.grant_id,
			);
			expect(await revoked).toMatchObject({
				status: 401,
				body: { error: "revoked" },
			});
		});
	});

	/** Namespaces that the fake index was asked for, in call order. */
	function queried(semantic: ReturnType<typeof fakeSemantic>) {
		return semantic.index.calls.map((call) => call.detail);
	}

	/** Queried dimensions of the current month. */
	function queriedDimensions(fixture: TextStoreFixture): number {
		return fixture.storage.sql
			.exec<{ n: number }>(
				"SELECT queried_dimensions AS n FROM memory_semantic_use WHERE period LIKE 'month:%'",
			)
			.one().n;
	}

	it("makes no index query when each current record has its local vector", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.defaultQueryBehavior = { mode: "never" };
			seedLocal(fixture, { n: 1 });
			seedLocal(fixture, { n: 2, scope: MEMORY_GENERAL_SCOPE });
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1), id(2)],
				semantic: "complete",
			});
			expect(queried(semantic)).toEqual([]);
			expect(queriedDimensions(fixture)).toBe(0);
			expect(rows(fixture, "memory_external_calls")).toBe(0);
		});
	});

	it("makes no index query for two scopes without a record", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [],
				semantic: "complete",
			});
			expect(queried(semantic)).toEqual([]);
		});
	});

	it("asks the index only for the scope that is not complete", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedLocal(fixture, { n: 1 });
			seedRow(fixture, {
				n: 2,
				scope: MEMORY_GENERAL_SCOPE,
				condition: "When tests run",
				conclusion: "Read the log.",
			});
			indexRow(semantic.index, {
				n: 2,
				scope: MEMORY_GENERAL_SCOPE,
				text: "tests",
			});
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1), id(2)],
				semantic: "complete",
			});
			expect(queried(semantic)).toEqual([MEMORY_GENERAL_SCOPE]);
			expect(queriedDimensions(fixture)).toBe(1_024);
		});
	});

	it("reports the complete local scope when the query of the other scope fails", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.defaultQueryBehavior = { mode: "fail" };
			seedLocal(fixture, { n: 1 });
			seedRow(fixture, {
				n: 2,
				scope: MEMORY_GENERAL_SCOPE,
				condition: "When tests run",
				conclusion: "Read the log.",
			});
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1)],
				semantic: "project_only",
			});
		});
	});

	it("keeps a scope complete with a record that may not be embedded", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedLocal(fixture, { n: 1 });
			seedRow(fixture, {
				n: 2,
				condition: "When the tests need a token",
				conclusion: `Use ghp_${"a1B2".repeat(9)} for it.`,
			});
			expect(await hybrid(recallPruebas(fixture, semantic))).toEqual({
				ids: [id(1)],
				semantic: "complete",
			});
			expect(queried(semantic)).toEqual([]);
		});
	});

	it("gives the same result from the index and from the local vectors", async () => {
		/** Vector whose cosine with the query concept is `score`. */
		const scored = (score: number) =>
			fakeConceptVector("tests").map((value, index) =>
				index === 1 ? Math.sqrt(1 - score ** 2) : value * score,
			);
		const scores = [0.499, 0.501, 0.9, 0.7];
		/** Recall over four records of `scores`, in the local table or in the index. */
		const found = async (local: boolean) => {
			let reply: Awaited<ReturnType<typeof hybrid>> | undefined;
			await withRecall(async (fixture) => {
				setBudget(fixture);
				const semantic = fakeSemantic();
				for (const [n, score] of scores.entries()) {
					seedLocal(fixture, { n, values: scored(score) });
					semantic.index.put(PROJECT, `vector-${n}`, scored(score), {
						memory_id: id(n),
						rev: 1,
						epoch: TEXT_FIXTURE_EPOCH,
					});
				}
				if (!local)
					fixture.storage.sql.exec("DELETE FROM memory_local_vectors");
				reply = await hybrid(recallPruebas(fixture, semantic));
				expect(queried(semantic)).toEqual(local ? [] : [PROJECT]);
			});
			return reply;
		};
		const fromIndex = await found(false);
		expect(fromIndex).toEqual({
			ids: [id(2), id(3), id(1)],
			semantic: "complete",
		});
		expect(await found(true)).toEqual(fromIndex);
	});

	it("turns the semantic path off when the day budget is spent", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture, 1, 10);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			const store = hybridStore(fixture, semantic);
			expect(
				(
					await hybrid(
						store.recall(ADAPTER, request({ query: "pruebas", turn: 1 }), true),
					)
				).semantic,
			).toBe("complete");
			expect(
				(
					await hybrid(
						store.recall(ADAPTER, request({ query: "pruebas", turn: 2 }), true),
					)
				).semantic,
			).toBe("unavailable");
			expect(semantic.embedder.calls).toHaveLength(1);
		});
	});

	it("turns the semantic path off at four unconfirmed calls", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			for (let n = 0; n < 4; n += 1)
				fixture.storage.sql.exec(
					"INSERT INTO memory_external_calls VALUES (?, 'query', NULL, 'instance-a', 'unconfirmed', ?)",
					`call-${n}`,
					NOW,
				);
			expect(
				await hybrid(
					hybridStore(fixture, semantic).recall(
						ADAPTER,
						request({ query: "tests" }),
						true,
					),
				),
			).toEqual({ ids: [id(1)], semantic: "unavailable" });
			expect(semantic.embedder.calls).toEqual([]);
		});
	});

	it("refuses with revoked when the grant is revoked while the semantic path waits", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.embedder.behavior = { delayMs: 20 };
			const pending = hybridStore(fixture, semantic).recall(
				ADAPTER,
				request({ query: "pruebas" }),
				true,
			);
			fixture.storage.sql.exec(
				"INSERT INTO revoked_grants (grant_id, at) VALUES (?, ?)",
				ADAPTER.grant_id,
				NOW,
			);
			expect(await pending).toMatchObject({
				status: 401,
				body: { error: "revoked" },
			});
		});
	});

	it("refuses with grant_disabled when the owner turns recall off while the semantic path waits", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.embedder.behavior = { delayMs: 20 };
			const pending = hybridStore(fixture, semantic).recall(
				ADAPTER,
				request({ query: "pruebas" }),
				true,
			);
			fixture.storage.sql.exec(
				"INSERT INTO memory_grant_controls (grant_id, capture_enabled, recall_enabled, updated_at) VALUES (?, 1, 0, ?)",
				ADAPTER.grant_id,
				NOW,
			);
			const reply = await pending;
			expect(reply).toMatchObject({
				status: 403,
				body: { error: "grant_disabled" },
			});
			expect(reply.body).not.toHaveProperty("snippets");
		});
	});

	/** Eight parallel recalls of `query`, each of its own session `<prefix>-<n>`. */
	function eight(
		store: SqliteMemoryRecall,
		prefix: string,
		query = "pruebas",
		budgetMs?: number,
	) {
		return Promise.all(
			Array.from({ length: 8 }, (_, n) =>
				hybrid(
					store.recall(
						ADAPTER,
						request({
							query,
							session: `${prefix}-000${n}`,
							...(budgetMs === undefined ? {} : { budget_ms: budgetMs }),
						}),
						true,
					),
				),
			),
		);
	}

	it("gives the semantic path to eight parallel recalls and denies the ninth at once", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.embedder.behavior = { delayMs: 20 };
			const store = hybridStore(fixture, semantic);
			const running = eight(store, "session");
			expect(
				await store.recall(ADAPTER, request({ session: "session-0009" }), true),
			).toMatchObject({ status: 429, body: { error: "admission_limited" } });
			expect(callRows(fixture, "active")).toBe(8);
			expect(await running).toEqual(
				Array.from({ length: 8 }, () => ({
					ids: [id(1)],
					semantic: "complete",
				})),
			);
			expect(semantic.embedder.calls).toHaveLength(8);
			expect(rows(fixture, "memory_external_calls")).toBe(0);
		});
	});

	it("frees every read slot after failed provider calls", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			const store = hybridStore(fixture, semantic);
			semantic.embedder.behavior = { mode: "fail" };
			expect(await eight(store, "session-a", "tests run")).toEqual(
				Array.from({ length: 8 }, () => ({
					ids: [id(1)],
					semantic: "unavailable",
				})),
			);
			semantic.embedder.behavior = {};
			expect(await eight(store, "session-b")).toEqual(
				Array.from({ length: 8 }, () => ({
					ids: [id(1)],
					semantic: "complete",
				})),
			);
		});
	});

	it("frees every read slot after the deadline, and a provider that hangs turns the semantic path off", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.index.defaultQueryBehavior = { mode: "never" };
			const store = hybridStore(fixture, semantic);
			/** Literal result of each recall without the semantic path. */
			const literal = Array.from({ length: 8 }, () => ({
				ids: [id(1)],
				semantic: "unavailable",
			}));
			expect(await eight(store, "session-a", "tests run", 250)).toEqual(
				literal,
			);
			// The worst case of eight recalls: two late queries each.
			expect(callRows(fixture, "unconfirmed")).toBe(16);
			expect(await eight(store, "session-b", "tests run")).toEqual(literal);
			expect(semantic.embedder.calls).toHaveLength(8);
			expect(callRows(fixture, "unconfirmed")).toBe(16);
		});
	});

	it("turns the semantic path off after four recalls in a row with a late embedding", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			semantic.embedder.behavior = { mode: "never" };
			const store = hybridStore(fixture, semantic);
			for (let n = 0; n < 6; n += 1)
				expect(
					await hybrid(
						store.recall(
							ADAPTER,
							request({
								query: "tests run",
								session: `session-000${n}`,
								budget_ms: 250,
							}),
							true,
						),
					),
				).toEqual({ ids: [id(1)], semantic: "unavailable" });
			expect(semantic.embedder.calls).toHaveLength(4);
			expect(callRows(fixture, "unconfirmed")).toBe(4);
		});
	});

	it("frees the read slot when the semantic gate throws", async () => {
		await withRecall(async (fixture) => {
			setBudget(fixture);
			const semantic = fakeSemantic();
			seedFacts(fixture, semantic);
			const inFlight = new MemoryInFlight();
			for (let n = 1; n < 8; n += 1) inFlight.tryAcquire("read");
			fixture.storage.sql.exec(
				"CREATE TRIGGER refuse_use BEFORE INSERT ON memory_semantic_use BEGIN SELECT RAISE(ABORT, 'refused'); END",
			);
			await expect(
				hybridStore(fixture, semantic, inFlight).recall(
					ADAPTER,
					request({ query: "pruebas" }),
					true,
				),
			).rejects.toThrow();
			expect(inFlight.tryAcquire("read")).not.toBeNull();
		});
	});
});
