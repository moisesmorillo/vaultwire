import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import type { Env } from "@worker/env";
import {
	approveMemoryConsent,
	call,
	epochOf,
	issueMemoryToken,
	issueVaultToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	projectIdOf,
	registerClient,
	SESSION,
	sendOwnerMemoryAction,
	settleMemoryReconcile,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { fakeSemantic } from "@worker/test-fixtures/memory-semantic-fakes";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Isolated memory environment of this suite, with the Vault memory flag on, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Send one capture with a bearer token and a raw or JSON body. */
async function captureCall(
	bindings: Env,
	token: string,
	body: unknown,
): Promise<Response> {
	return call(bindings, "/memory/v1/capture", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

/** One valid v1 create request for the current epoch, with a fresh UUIDv7 key. */
function captureBody(epoch: unknown): Record<string, unknown> {
	const hex = Date.now().toString(16).padStart(12, "0");
	const random = crypto.randomUUID().slice(-12);
	return {
		session: SESSION,
		epoch,
		key: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-${random}`,
		turn: "turn-0001",
		intent: "create",
		candidate: {
			schema_version: 1,
			kind: "convention",
			condition: "When the capture route runs",
			learning: "It writes one pilot note.",
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
			source: "apps/worker/src/transport/memory.ts",
		},
		attestation: [{ type: "user_statement", observed_turn: "turn-0001" }],
		recalled_ids: [],
	};
}

describe("memory capture route", () => {
	it("captures with an adapter token and replays the receipt", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall memory:capture", remote, project: "new" },
		);
		const body = captureBody(await epochOf(bindings));
		const first = await captureCall(bindings, adapter.access_token, body);
		expect(first.status).toBe(200);
		expect(first.headers.get("cache-control")).toBe("no-store");
		const created = (await first.json()) as { result: string };
		expect(created.result).toBe("created");
		const again = await captureCall(bindings, adapter.access_token, body);
		expect(await again.json()).toEqual(created);
	});

	it("refuses recall and vault tokens, and malformed or oversized bodies", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project: "new" },
		);
		const epoch = await epochOf(bindings);
		const denied = await captureCall(
			bindings,
			recall.access_token,
			captureBody(epoch),
		);
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"forbidden_scope",
		);
		const vault = await issueVaultToken(
			bindings,
			await registerClient(bindings),
			ORIGIN,
		);
		expect(
			(await captureCall(bindings, vault.access_token, captureBody(epoch)))
				.status,
		).toBe(401);
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote,
				project: await projectIdOf(bindings, "github.com/org/repo"),
			},
		);
		const { session: _session, ...noSession } = captureBody(epoch);
		const malformed = await captureCall(
			bindings,
			adapter.access_token,
			noSession,
		);
		expect(malformed.status).toBe(400);
		const body = captureBody(epoch);
		const badCandidate = await captureCall(bindings, adapter.access_token, {
			...body,
			candidate: { ...(body.candidate as object), extra: "x" },
		});
		expect(badCandidate.status).toBe(422);
		expect(((await badCandidate.json()) as { error: string }).error).toBe(
			"invalid_candidate",
		);
		const oversized = await captureCall(
			bindings,
			adapter.access_token,
			JSON.stringify({ ...body, padding: "x".repeat(16_384) }),
		);
		expect(oversized.status).toBe(400);
	});

	it("is absent when memory is disabled", async () => {
		const response = await call(memoryEnv(false), "/memory/v1/capture", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(404);
	});
});

/**
 * Give the live Vault fake semantic ports for its alarm requests, its indexer and its recall.
 * The test bindings hold none. An eviction removes the fakes, so a test calls this again.
 */
function useSemantic(
	vault: ReturnType<typeof vaultOf>,
	semantic: ReturnType<typeof fakeSemantic>,
): Promise<void> {
	return runInDurableObject(vault, (instance) => {
		Reflect.set(instance, "memorySemantic", semantic.ports);
		for (const name of ["memoryIndexer", "memoryRecallStore"]) {
			const store = Reflect.get(instance, name) as object;
			const ports = Reflect.get(store, "ports") as object;
			Reflect.set(store, "ports", { ...ports, semantic: semantic.ports });
		}
	});
}

/** Native alarm time of a Vault in Unix milliseconds, or `null`. */
function alarmOf(vault: ReturnType<typeof vaultOf>): Promise<number | null> {
	return runInDurableObject(vault, (_instance, state) =>
		state.storage.getAlarm(),
	);
}

/** An adapter token on a new project of `bindings`, with recall and capture. */
async function adapterToken(bindings: Env): Promise<string> {
	const adapter = await issueMemoryToken(
		bindings,
		await registerClient(bindings),
		{
			scope: "memory:recall memory:capture",
			remote: "git@github.com:org/repo.git",
			project: "new",
		},
	);
	await settleMemoryReconcile(bindings);
	return adapter.access_token;
}

/** Capture one learning through the route and check that the Vault created it. */
async function captureLearning(
	bindings: Env,
	token: string,
	epoch: unknown,
	learning: string,
): Promise<void> {
	const body = captureBody(epoch);
	const reply = await captureCall(bindings, token, {
		...body,
		candidate: { ...(body.candidate as object), learning },
	});
	expect(((await reply.json()) as { result: string }).result).toBe("created");
}

/** Semantic recall of "pruebas" through the route: the conclusions of the snippets. */
async function recallTests(
	bindings: Env,
	token: string,
	turn: number,
): Promise<string[]> {
	const response = await call(bindings, "/memory/v1/recall", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ query: "pruebas", session: SESSION, turn }),
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as {
		snippets: { conclusion: string }[];
	};
	return body.snippets.map((snippet) => snippet.conclusion);
}

describe("memory index lag", () => {
	it("requests one alarm within about a second for a burst of captures", async () => {
		const bindings = memoryEnv();
		const token = await adapterToken(bindings);
		const epoch = await epochOf(bindings);
		const vault = vaultOf(bindings);
		const semantic = fakeSemantic();
		// A new instance has no earlier index batch, so the five-second spacing does not apply.
		await evictDurableObject(vault);
		await useSemantic(vault, semantic);
		await runInDurableObject(vault, (_instance, state) =>
			state.storage.deleteAlarm(),
		);
		const before = Date.now();
		await captureLearning(bindings, token, epoch, "Learning number 0 here.");
		const first = (await alarmOf(vault)) ?? Number.POSITIVE_INFINITY;
		expect(first).toBeGreaterThanOrEqual(before + 1_000);
		expect(first).toBeLessThanOrEqual(Date.now() + 1_000);
		for (let n = 1; n < 4; n += 1)
			await captureLearning(
				bindings,
				token,
				epoch,
				`Learning number ${n} here.`,
			);
		const pending = await alarmOf(vault);
		// The alarm can already have run on a slow machine. Else it is the first one.
		if (pending !== null && Date.now() < first) expect(pending).toBe(first);
	});

	it("finds a capture by meaning in ten seconds while the index serves nothing", async () => {
		const bindings = memoryEnv();
		const token = await adapterToken(bindings);
		const epoch = await epochOf(bindings);
		const vault = vaultOf(bindings);
		const semantic = fakeSemantic();
		semantic.index.servesUpserts = false;
		await useSemantic(vault, semantic);
		await captureLearning(bindings, token, epoch, "Run the tests twice.");
		// The native alarm runs the indexer. The test never calls it.
		await vi.waitFor(() => expect(semantic.index.ids()).toHaveLength(1), {
			timeout: 10_000,
			interval: 50,
		});
		expect(await recallTests(bindings, token, 1)).toEqual([
			"Run the tests twice.",
		]);
	}, 15_000);

	it("serves eight sessions in parallel on one grant and denies the ninth", async () => {
		const bindings = memoryEnv();
		const token = await adapterToken(bindings);
		const vault = vaultOf(bindings);
		const semantic = fakeSemantic();
		semantic.embedder.behavior = { delayMs: 400 };
		await useSemantic(vault, semantic);
		const replies = await Promise.all(
			Array.from({ length: 9 }, async (_, n) => {
				const response = await call(bindings, "/memory/v1/recall", {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({
						query: "pruebas",
						session: `parallel-000${n}`,
						turn: 1,
					}),
				});
				const body = (await response.json()) as {
					semantic_coverage?: string;
					error?: string;
				};
				return `${response.status} ${body.semantic_coverage ?? body.error}`;
			}),
		);
		expect(replies.sort()).toEqual([
			...Array.from({ length: 8 }, () => "200 complete"),
			"429 admission_limited",
		]);
	});

	it("waits 60 seconds after a full call ledger, also after a new capture", async () => {
		const bindings = memoryEnv();
		const token = await adapterToken(bindings);
		const epoch = await epochOf(bindings);
		const vault = vaultOf(bindings);
		const semantic = fakeSemantic();
		await evictDurableObject(vault);
		await useSemantic(vault, semantic);
		await runInDurableObject(vault, (instance, state) => {
			for (let n = 0; n < 4; n += 1)
				state.storage.sql.exec(
					"INSERT INTO memory_external_calls VALUES (?, 'query', NULL, ?, 'unconfirmed', ?)",
					`call-${n}`,
					Reflect.get(instance, "instanceId"),
					Date.now(),
				);
		});
		const before = Date.now();
		await captureLearning(bindings, token, epoch, "Run the tests twice.");
		// The native alarm finds the full ledger and starts the wait.
		await vi.waitFor(
			async () =>
				expect(await alarmOf(vault)).toBeGreaterThanOrEqual(before + 60_000),
			{ timeout: 10_000, interval: 50 },
		);
		const held = await alarmOf(vault);
		await captureLearning(bindings, token, epoch, "Run the tests again.");
		await runInDurableObject(vault, (instance) =>
			vi.waitFor(() =>
				expect(Reflect.get(instance, "memoryIndexAlarmPending")).toBe(false),
			),
		);
		expect(await alarmOf(vault)).toBe(held);
		expect(semantic.embedder.calls).toEqual([]);
	}, 15_000);

	it("gives a capture its vector after an eviction before the alarm", async () => {
		const bindings = memoryEnv();
		const token = await adapterToken(bindings);
		const epoch = await epochOf(bindings);
		const vault = vaultOf(bindings);
		await useSemantic(vault, fakeSemantic());
		await captureLearning(bindings, token, epoch, "Run the tests twice.");
		const requested = await alarmOf(vault);
		expect(requested).not.toBeNull();
		await evictDurableObject(vault);
		const semantic = fakeSemantic();
		semantic.index.servesUpserts = false;
		await useSemantic(vault, semantic);
		expect(await alarmOf(vault)).toBe(requested);
		await vi.waitFor(() => expect(semantic.index.ids()).toHaveLength(1), {
			timeout: 10_000,
			interval: 50,
		});
		await evictDurableObject(vault);
		await useSemantic(vault, semantic);
		expect(await recallTests(bindings, token, 1)).toEqual([
			"Run the tests twice.",
		]);
	}, 15_000);
});

describe("memory index alarm", () => {
	it("indexes a capture that commits while the index batch waits for Vectorize", async () => {
		const bindings = memoryEnv();
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote: "git@github.com:org/repo.git",
				project: "new",
			},
		);
		const epoch = await epochOf(bindings);
		const vault = vaultOf(bindings);
		const semantic = fakeSemantic();
		// The test bindings hold no semantic ports, so give the live Vault the fakes.
		await runInDurableObject(vault, (instance) => {
			Reflect.set(instance, "memorySemantic", semantic.ports);
			const indexer = Reflect.get(instance, "memoryIndexer") as object;
			const ports = Reflect.get(indexer, "ports") as object;
			Reflect.set(indexer, "ports", { ...ports, semantic: semantic.ports });
		});
		/** Capture one learning and check that the Vault created it. */
		const capture = async (learning: string) => {
			const body = captureBody(epoch);
			const reply = await captureCall(bindings, adapter.access_token, {
				...body,
				candidate: { ...(body.candidate as object), learning },
			});
			expect(((await reply.json()) as { result: string }).result).toBe(
				"created",
			);
		};
		await capture("The first learning opens the first outbox row.");

		// The first upsert ends only after the second capture committed. Plain flags cross the
		// Durable Object border, because a promise of one object cannot resume another.
		const hold = { waiting: false, released: false };
		const upsert = semantic.index.upsert.bind(semantic.index);
		semantic.index.upsert = async (records) => {
			hold.waiting = true;
			while (!hold.released) await scheduler.wait(5);
			await upsert(records);
		};
		const running = runInDurableObject(vault, async (instance, state) => {
			await state.storage.deleteAlarm();
			await instance.alarm();
			return state.storage.getAlarm();
		});
		await vi.waitFor(() => expect(hold.waiting).toBe(true));
		await capture("The second learning commits during the batch.");
		hold.released = true;

		const next = (await running) ?? Number.POSITIVE_INFINITY;
		expect(semantic.index.ids()).toHaveLength(1);
		expect(next).toBeLessThanOrEqual(Date.now() + 60_000);
		await runInDurableObject(vault, (instance) => instance.alarm());
		expect(semantic.index.ids()).toHaveLength(2);
	});

	it("indexes a row that an earlier alarm left open, without a new capture", async () => {
		const bindings = memoryEnv();
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote: "git@github.com:org/repo.git",
				project: "new",
			},
		);
		const vault = vaultOf(bindings);
		// No semantic ports at the capture: the row opens and no index alarm follows.
		await captureCall(
			bindings,
			adapter.access_token,
			captureBody(await epochOf(bindings)),
		);
		const semantic = fakeSemantic();
		await runInDurableObject(vault, async (instance) => {
			const indexer = Reflect.get(instance, "memoryIndexer") as object;
			const ports = Reflect.get(indexer, "ports") as object;
			Reflect.set(indexer, "ports", { ...ports, semantic: semantic.ports });
			await instance.alarm();
		});
		expect(semantic.index.ids()).toHaveLength(1);
	});
});

describe("owner memory reconcile alarm", () => {
	it("requests an alarm within 60 s after a console resume or deletion and never delays an earlier one", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		/** Apply one project state at the current owner revision. */
		const setState = async (state: "active" | "suspended") => {
			const current = await vault.readMemoryOwnerState("synthetic-owner");
			return vault.applyMemoryOwnerAction("synthetic-owner", {
				action: "set_project_state",
				project_id: projectId,
				state,
				expected_owner_revision: current?.owner_revision ?? 0,
			});
		};
		/** Set or read the native alarm of the test Vault. */
		const alarm = (value?: number) =>
			runInDurableObject(vault, async (_instance, state) => {
				if (value !== undefined) await state.storage.setAlarm(value);
				return state.storage.getAlarm();
			});
		expect((await setState("suspended")).ok).toBe(true);
		await alarm(Date.now() + 3_600_000);
		expect((await setState("active")).ok).toBe(true);
		const resumed = (await alarm()) ?? Number.POSITIVE_INFINITY;
		expect(resumed).toBeLessThanOrEqual(Date.now() + 60_000);
		expect((await setState("suspended")).ok).toBe(true);
		const early = Date.now() + 5_000;
		await alarm(early);
		expect((await setState("active")).ok).toBe(true);
		expect(await alarm()).toBe(early);
	});

	it("requests an alarm within 60 s after a console project deletion", async () => {
		const bindings = memoryEnv();
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		await runInDurableObject(vault, (_instance, state) =>
			state.storage.setAlarm(Date.now() + 3_600_000),
		);
		const current = await vault.readMemoryOwnerState("synthetic-owner");
		const deleted = await vault.applyMemoryOwnerAction("synthetic-owner", {
			action: "delete_project",
			project_id: projectId,
			expected_owner_revision: current?.owner_revision ?? 0,
		});
		expect(deleted.ok).toBe(true);
		const alarm = await runInDurableObject(vault, (_instance, state) =>
			state.storage.getAlarm(),
		);
		expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
			Date.now() + 60_000,
		);
	});

	it("requests an alarm within 60 s after an owner page project deletion", async () => {
		const bindings = memoryEnv();
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		await runInDurableObject(vault, (_instance, state) =>
			state.storage.setAlarm(Date.now() + 3_600_000),
		);
		expect(
			(
				await sendOwnerMemoryAction(bindings, {
					action: "delete_project",
					project_id: projectId,
				})
			).status,
		).toBe(200);
		const alarm = await runInDurableObject(vault, (_instance, state) =>
			state.storage.getAlarm(),
		);
		expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
			Date.now() + 60_000,
		);
	});

	it("reports a committed console action even when the alarm request fails", async () => {
		const bindings = memoryEnv();
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		const current = await vault.readMemoryOwnerState("synthetic-owner");
		const outcome = await runInDurableObject(vault, async (instance, state) => {
			vi.spyOn(state.storage, "getAlarm").mockRejectedValue(
				new Error("synthetic alarm failure"),
			);
			vi.spyOn(console, "warn").mockImplementation(() => undefined);
			return instance.applyMemoryOwnerAction("synthetic-owner", {
				action: "delete_project",
				project_id: projectId,
				expected_owner_revision: current?.owner_revision ?? 0,
			});
		});
		expect(outcome.ok).toBe(true);
		const after = await vault.readMemoryOwnerState("synthetic-owner");
		expect(after?.projects ?? []).toEqual([]);
	});
});

describe("memory capture route authority pre-check", () => {
	it("refuses a revoked or recall-only token before it reads the body", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project: "new" },
		);
		const recallReply = await captureCall(bindings, recall.access_token, "{");
		expect(recallReply.status).toBe(403);
		expect(((await recallReply.json()) as { error: string }).error).toBe(
			"forbidden_scope",
		);
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote,
				project: await projectIdOf(bindings, "github.com/org/repo"),
			},
		);
		await runInDurableObject(vaultOf(bindings), (_instance, state) => {
			for (const { grant_id } of state.storage.sql
				.exec<{ grant_id: string }>("SELECT grant_id FROM memory_grants")
				.toArray())
				state.storage.sql.exec(
					"INSERT INTO revoked_grants VALUES (?, 1)",
					grant_id,
				);
		});
		const revoked = await captureCall(bindings, adapter.access_token, "{");
		expect(revoked.status).toBe(401);
		expect(((await revoked.json()) as { error: string }).error).toBe("revoked");
	});
});

/** Owner revision of the Vault, `0` before the first owner change. */
async function ownerRevisionOf(bindings: Env): Promise<number> {
	return runInDurableObject(
		vaultOf(bindings),
		(_instance, durable) =>
			durable.storage.sql
				.exec<{ owner_revision: number }>(
					"SELECT owner_revision FROM memory_owner_state WHERE singleton = 1",
				)
				.toArray()[0]?.owner_revision ?? 0,
	);
}

/** Open `conflicts` capacity issues of the Vault. */
async function openConflictIssues(bindings: Env): Promise<string[]> {
	return runInDurableObject(vaultOf(bindings), (_instance, durable) =>
		durable.storage.sql
			.exec<{ subject: string }>(
				"SELECT subject FROM memory_issues WHERE kind = 'capacity' AND state = 'open' AND subject LIKE '%:conflicts'",
			)
			.toArray()
			.map(({ subject }) => subject),
	);
}

describe("memory capture conflict capacity through the route", () => {
	it("opens and resolves the conflicts issue without an owner revision change", async () => {
		const bindings = memoryEnv();
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote: "git@github.com:org/conflicts.git",
				project: "new",
			},
		);
		const epoch = await epochOf(bindings);
		const created = (await (
			await captureCall(bindings, adapter.access_token, captureBody(epoch))
		).json()) as { memory_id: string; etag: string };
		const projectId = await runInDurableObject(
			vaultOf(bindings),
			(_instance, durable) => {
				const { project_id } = durable.storage.sql
					.exec<{ project_id: string }>(
						"SELECT project_id FROM memory_projects LIMIT 1",
					)
					.one();
				for (let index = 0; index < 32; index += 1)
					durable.storage.sql.exec(
						"INSERT INTO memory_conflicts VALUES (?, ?, ?, 'open', 'x', ?, 1, NULL)",
						`0190a000-0000-7000-8000-${String(index).padStart(12, "0")}`,
						project_id,
						`seed/conflict-${index}.md`,
						`seed-${index}`,
					);
				return project_id;
			},
		);
		/** One replace of the created head with new learning text. */
		const replace = (learning: string) => {
			const body = captureBody(epoch);
			return {
				...body,
				intent: "replace",
				prior: { memory_id: created.memory_id, etag: created.etag },
				recalled_ids: [created.memory_id],
				candidate: {
					...(body.candidate as Record<string, unknown>),
					learning,
				},
			};
		};
		const before = await ownerRevisionOf(bindings);
		const refused = await captureCall(
			bindings,
			adapter.access_token,
			replace("It is refused at the conflict limit."),
		);
		expect(refused.status).toBe(429);
		expect(await refused.json()).toMatchObject({ error: "conflict_capacity" });
		expect(await openConflictIssues(bindings)).toEqual([
			`${projectId}:conflicts`,
		]);
		expect(await ownerRevisionOf(bindings)).toBe(before);
		await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
			durable.storage.sql.exec(
				"UPDATE memory_conflicts SET state = 'resolved' WHERE key = 'seed-0'",
			);
		});
		const replaced = await captureCall(
			bindings,
			adapter.access_token,
			replace("It passes after one conflict is resolved."),
		);
		expect(replaced.status).toBe(200);
		expect(await replaced.json()).toMatchObject({ result: "replaced" });
		expect(await openConflictIssues(bindings)).toEqual([]);
		expect(await ownerRevisionOf(bindings)).toBe(before);
	});
});
