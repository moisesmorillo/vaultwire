import { execFileSync } from "node:child_process";
import {
	readdir,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { flushStaged } from "@memory-core/flush";
import { wireTurnId } from "@memory-core/ids";
import { observeTest, proposeCandidate } from "@memory-core/propose";
import { automaticRecall, rememberRecalled } from "@memory-core/recall";
import { updateSession } from "@memory-core/session";
import { listStaged } from "@memory-core/staging";
import { DOMAIN_RULES } from "@memory-core/test-fixtures/domain-rules";
import {
	EPOCH,
	ETAG_A,
	enrolledService,
	freezeMonotonic,
	MEMORY_A,
	MEMORY_B,
	makeRepository,
	recallReply,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { MemoryTurnIdSchema } from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/**
 * Timeout in milliseconds for tests that stage 31 or more candidates in sequence. Each
 * proposal does a locked file-system write. These tests take under 1 s locally but
 * exceeded the 5 s vitest default on hosted ubuntu-latest runners.
 */
const STAGING_LOOP_TIMEOUT_MS = 30_000;

/** Recalled fixture snippet. */
const SNIPPET = {
	memory_id: MEMORY_A,
	condition: "When a protocol shape changes",
	conclusion: "Define it once in packages/protocol with Zod.",
};

/** Session context of the fixture host session. */
function session(
	cwd: string,
	sessionKey = "claude-1",
	hostSessionId = "session-0001",
) {
	return { sessionKey, hostSessionId, cwd };
}

/** Valid candidate with user statement evidence. Each test changes one field. */
function candidate(
	patch: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		schema_version: 1,
		kind: "convention",
		condition: "When a hook needs the session",
		learning: "Read CLAUDE_PID from the environment of both processes.",
		evidence: [
			{ type: "user_statement", observation: "The owner confirmed it." },
		],
		source: "packages/memory-core/src/session.ts",
		recalled_ids: [],
		...patch,
	};
}

/** Enroll one repository and run one recall turn that returns the fixture snippet. */
async function recalledTurn() {
	const fixture = await enrolledService({
		"POST /memory/v1/recall": () => recallReply([SNIPPET]),
	});
	await automaticRecall(fixture.runtime, {
		...session(fixture.repository.path),
		turnId: "turn-1",
		prompt: "check normalizeGitRemote",
		startedAt: freezeMonotonic(fixture.runtime),
	});
	return fixture;
}

describe("wireTurnId", () => {
	it("keeps a conforming host turn ID and maps any other ID once and stably", () => {
		expect(wireTurnId("turn-1_A")).toBe("turn-1_A");
		const ids = ["a.b", "a:b", "a/b", "x".repeat(200)];
		const mapped = ids.map(wireTurnId);
		for (const [index, id] of ids.entries()) {
			const wire = mapped[index] ?? "";
			expect(wire).toMatch(/^t[0-9a-f]+$/);
			expect(MemoryTurnIdSchema.safeParse(wire).success).toBe(true);
			expect(wireTurnId(id)).toBe(wire);
		}
		expect(new Set(mapped).size).toBe(ids.length);
	});
});

describe("proposeCandidate", () => {
	it("stages the mapped wire turn for a host turn ID that the wire refuses", async () => {
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([SNIPPET]),
		});
		const hostTurn = "prompt.1:abc/def";
		await automaticRecall(fixture.runtime, {
			...session(fixture.repository.path),
			turnId: hostTurn,
			prompt: "check normalizeGitRemote",
			startedAt: freezeMonotonic(fixture.runtime),
		});
		await observeTest(fixture.runtime, session(fixture.repository.path), {
			command: "bun run check",
			outcome: "pass",
		});
		expect(
			await proposeCandidate(
				fixture.runtime,
				session(fixture.repository.path),
				candidate({
					evidence: [
						{ type: "user_statement", observation: "The owner said so." },
						{
							type: "test",
							command: "bun run check",
							outcome: "pass",
							observation: "Ran it.",
						},
					],
				}),
			),
		).toMatchObject({ status: "staged" });
		const [entry] = await listStaged(fixture.runtime, "claude-1");
		const wire = wireTurnId(hostTurn);
		expect(entry?.turn_id).toBe(wire);
		expect(entry?.attestation).toEqual([
			{ type: "user_statement", observed_turn: wire },
			{ type: "test", observed_turn: wire },
		]);
	});

	it("stages a valid candidate in a 0600 store and never says saved", async () => {
		const { runtime, repository } = await recalledTurn();
		const result = await proposeCandidate(
			runtime,
			session(repository.path),
			candidate(),
		);
		expect(result).toMatchObject({ status: "staged" });
		expect(JSON.stringify(result)).not.toMatch(/saved/i);
		const staged = await listStaged(runtime, "claude-1");
		expect(staged).toHaveLength(1);
		expect(staged[0]).toMatchObject({
			intent: "create",
			host_session_id: "session-0001",
		});
		expect(staged[0]?.key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
		const directory = join(runtime.directories.state, "staging");
		for (const name of await readdir(directory))
			expect((await stat(join(directory, name))).mode & 0o777).toBe(0o600);
	});

	it("keeps twelve recalled memories of a turn and sends at most nine IDs", async () => {
		const { runtime, repository } = await recalledTurn();
		const context = session(repository.path);
		/** ID of the recalled memory number `index`. */
		const id = (index: number) =>
			`${MEMORY_A.slice(0, -2)}${(index + 16).toString(16)}`;
		const ids = Array.from({ length: 13 }, (_, index) => id(index));
		await updateSession(runtime, context, (state) =>
			rememberRecalled(
				{ ...state, recalled: [] },
				ids.map((memory_id) => ({
					...SNIPPET,
					memory_id,
					etag: ETAG_A,
					scope: "project",
					scope_label: "github.com/example/repo",
				})),
			),
		);
		const oldest = id(0);
		for (const replaces of [undefined, oldest, id(11)])
			expect(
				await proposeCandidate(
					runtime,
					context,
					candidate(replaces ? { recalled_ids: [replaces], replaces } : {}),
				),
			).toMatchObject({ status: "staged" });
		const sent = (await listStaged(runtime, context.sessionKey)).map(
			(entry) => entry.recalled_ids,
		);
		// The newest ones go out, and the replaced one is always in the list.
		const newest = ids.slice(3, 12);
		expect(sent).toHaveLength(3);
		expect(sent).toContainEqual([oldest, ...newest.slice(1)]);
		expect(sent.filter((list) => !list.includes(oldest))).toEqual([
			newest,
			newest,
		]);
	});

	it("derives a replacement from replaces and the recalled ETag", async () => {
		const { runtime, repository } = await recalledTurn();
		await proposeCandidate(
			runtime,
			session(repository.path),
			candidate({ recalled_ids: [MEMORY_A], replaces: MEMORY_A }),
		);
		const [entry] = await listStaged(runtime, "claude-1");
		expect(entry).toMatchObject({
			intent: "replace",
			prior: { memory_id: MEMORY_A, etag: ETAG_A },
			recalled_ids: [MEMORY_A],
		});
	});

	it("attests test evidence only for an observed command with the same outcome", async () => {
		const { runtime, repository } = await recalledTurn();
		/** Candidate with one test evidence item of `outcome`. */
		const test = (outcome: string) =>
			candidate({
				evidence: [
					{
						type: "test",
						command: "bun run check",
						outcome,
						observation: "Ran it.",
					},
				],
			});
		expect(
			await proposeCandidate(runtime, session(repository.path), test("pass")),
		).toEqual({
			status: "rejected",
			reason: "evidence_unattested",
			message: expect.stringContaining("ran alone"),
		});
		await observeTest(runtime, session(repository.path), {
			command: "bun run check",
			outcome: "fail",
		});
		expect(
			await proposeCandidate(runtime, session(repository.path), test("pass")),
		).toEqual({
			status: "rejected",
			reason: "evidence_unattested",
			message: expect.stringContaining("ran alone"),
		});
		expect(
			await proposeCandidate(runtime, session(repository.path), test("fail")),
		).toMatchObject({ status: "staged" });
	});

	it("attests commit evidence only for a commit of the bound repository", async () => {
		const { runtime, repository } = await recalledTurn();
		/** Candidate with one commit evidence item for `sha`. */
		const commit = (sha: string) =>
			candidate({ evidence: [{ type: "commit", sha, observation: "Seen." }] });
		expect(
			await proposeCandidate(
				runtime,
				session(repository.path),
				commit(repository.commit),
			),
		).toMatchObject({ status: "staged" });
		expect(
			await proposeCandidate(
				runtime,
				session(repository.path),
				commit("0".repeat(40)),
			),
		).toEqual({
			status: "rejected",
			reason: "evidence_unattested",
			message: expect.stringContaining("ran alone"),
		});
	});

	it("refuses a learning about one request, and says that no new try is needed", async () => {
		const { runtime, repository } = await recalledTurn();
		/** Propose `patch` in the recalled turn. */
		const propose = (patch: Record<string, unknown>) =>
			proposeCandidate(runtime, session(repository.path), candidate(patch));
		for (const patch of [
			{ condition: "When diagnosing the hook in this task" },
			{ learning: "The user asked not to change files." },
		])
			expect(await propose(patch)).toEqual({
				status: "rejected",
				reason: "one_request_only",
				message: expect.stringMatching(
					/^[^.]+\. Do not call .+ again for it\.$/,
				),
			});
		expect(await listStaged(runtime, "claude-1")).toEqual([]);
	});

	it("refuses evidence that only asks for work, until the checkout has a change", async () => {
		const { runtime, repository } = await recalledTurn();
		const input = candidate({
			evidence: [
				{ type: "user_statement", observation: "The user asked why it fails." },
			],
		});
		const context = session(repository.path);
		expect(await proposeCandidate(runtime, context, input)).toMatchObject({
			status: "rejected",
			reason: "request_is_no_evidence",
		});
		// A fix can exist that no test shows.
		await writeFile(join(repository.path, "fix.ts"), "export {};\n");
		expect(await proposeCandidate(runtime, context, input)).toMatchObject({
			status: "staged",
		});
	});

	it.each([
		"The user requested a diagnosis without file changes.",
		"The user asked to run the command and explain why it fails.",
		"El usuario pidió un diagnóstico sin cambiar archivos.",
	])(
		"never replaces a memory when the only evidence is: %s",
		async (observation) => {
			const { runtime, repository } = await recalledTurn();
			const context = session(repository.path);
			const input = candidate({
				learning: "The limit can be wrong, so check it before use.",
				replaces: MEMORY_A,
				recalled_ids: [MEMORY_A],
				evidence: [{ type: "user_statement", observation }],
			});
			const refusal = {
				status: "rejected",
				reason: "request_is_no_evidence",
				message: expect.stringMatching(
					/The old memory stays as it is\. Do not call .+ again for it\.$/,
				),
			};
			expect(await proposeCandidate(runtime, context, input)).toEqual(refusal);
			await writeFile(join(repository.path, "fix.ts"), "export {};\n");
			expect(await proposeCandidate(runtime, context, input)).toEqual(refusal);
			expect(await listStaged(runtime, context.sessionKey)).toEqual([]);
		},
	);

	it("says that the old memory stays when a correction is about one request", async () => {
		const { runtime, repository } = await recalledTurn();
		expect(
			await proposeCandidate(
				runtime,
				session(repository.path),
				candidate({
					learning: "The user asked not to change files.",
					replaces: MEMORY_A,
					recalled_ids: [MEMORY_A],
				}),
			),
		).toMatchObject({
			reason: "one_request_only",
			message: expect.stringContaining("The old memory stays as it is."),
		});
	});

	it("replaces a memory with a stated fact, a test or a commit in a changed checkout", async () => {
		const { runtime, repository } = await recalledTurn();
		const context = session(repository.path);
		await writeFile(join(repository.path, "fix.ts"), "export {};\n");
		await observeTest(runtime, context, {
			command: "bun run check",
			outcome: "pass",
		});
		/** The request for work that comes with each item. */
		const asked = {
			type: "user_statement",
			observation: "The user asked why it fails.",
		};
		for (const evidence of [
			[{ type: "user_statement", observation: "The limit is now 3600." }],
			[
				{
					type: "user_statement",
					observation: "The user said that the limit is now 3600.",
				},
			],
			[
				{
					type: "user_statement",
					observation:
						"The user asked for a diagnosis and said that the limit is now 3600.",
				},
			],
			[
				{
					type: "user_statement",
					observation:
						"El usuario pidió un diagnóstico y dijo que el límite ahora es 3600.",
				},
			],
			[
				asked,
				{
					type: "test",
					command: "bun run check",
					outcome: "pass",
					observation: "It passes with 3600.",
				},
			],
			[
				asked,
				{
					type: "commit",
					sha: repository.commit,
					observation: "It sets 3600.",
				},
			],
		])
			expect(
				await proposeCandidate(
					runtime,
					context,
					candidate({
						learning: "The limit is now 3600.",
						replaces: MEMORY_A,
						recalled_ids: [MEMORY_A],
						evidence,
					}),
				),
				JSON.stringify(evidence),
			).toMatchObject({ status: "staged" });
		const staged = await listStaged(runtime, context.sessionKey);
		expect(staged.map((entry) => entry.intent)).toEqual(
			Array.from({ length: 6 }, () => "replace"),
		);
	});

	it.each(DOMAIN_RULES)("stages the stated decision: %s", async (rule) => {
		const { runtime, repository } = await recalledTurn();
		const said = { type: "user_statement", observation: "The owner said so." };
		for (const patch of [
			{ learning: rule, evidence: [said] },
			{ condition: rule, evidence: [said] },
			// The model often quotes the user.
			{ learning: rule, evidence: [{ ...said, observation: rule }] },
		])
			expect(
				await proposeCandidate(
					runtime,
					session(repository.path),
					candidate(patch),
				),
			).toMatchObject({ status: "staged" });
	});

	it("stages a decision about the work of an agent when the evidence states a rule", async () => {
		const { runtime, repository } = await recalledTurn();
		expect(
			await proposeCandidate(
				runtime,
				session(repository.path),
				candidate({
					learning: "Do the diagnosis without changing any files.",
					evidence: [
						{
							type: "user_statement",
							observation: "The team decided that a diagnosis is read-only.",
						},
					],
				}),
			),
		).toMatchObject({ status: "staged" });
	});

	it("compares names only with the memories of the current turn", async () => {
		const known = {
			...SNIPPET,
			condition: "When the export stops with LedgerStaleError",
		};
		let reply = [known];
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () => recallReply(reply),
		});
		const context = session(fixture.repository.path);
		/** Open the turn `turnId` with its automatic recall. */
		const open = (turnId: string) =>
			automaticRecall(fixture.runtime, {
				...context,
				turnId,
				prompt: "check LedgerStaleError",
				startedAt: freezeMonotonic(fixture.runtime),
			});
		await open("turn-1");
		const input = candidate({
			learning: "LedgerStaleError went away with another snapshot.",
			evidence: [
				{
					type: "commit",
					sha: fixture.repository.commit,
					observation: "Passed.",
				},
			],
		});
		expect(
			await proposeCandidate(fixture.runtime, context, input),
		).toMatchObject({ reason: "already_in_memory" });
		reply = [];
		await open("turn-2");
		expect(
			await proposeCandidate(fixture.runtime, context, input),
		).toMatchObject({ status: "staged" });
	});

	it("stages what the user asked to remember", async () => {
		const { runtime, repository } = await recalledTurn();
		for (const observation of [
			"The user asked to remember that staging has no cron.",
			"When smokeMarker is asked, the value is 42.",
		])
			expect(
				await proposeCandidate(
					runtime,
					session(repository.path),
					candidate({ evidence: [{ type: "user_statement", observation }] }),
				),
				observation,
			).toMatchObject({ status: "staged" });
	});

	it("names the recalled memory that holds the same specific name", async () => {
		const known = {
			...SNIPPET,
			condition: "When the export stops with LedgerStaleError",
		};
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([known]),
		});
		const context = session(fixture.repository.path);
		await automaticRecall(fixture.runtime, {
			...context,
			turnId: "turn-1",
			prompt: "check LedgerStaleError",
			startedAt: freezeMonotonic(fixture.runtime),
		});
		const sha = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: fixture.repository.path,
			encoding: "utf8",
		}).trim();
		const input = {
			learning: "LedgerStaleError went away with another snapshot.",
			evidence: [{ type: "commit", sha, observation: "The export passed." }],
		};
		expect(
			await proposeCandidate(fixture.runtime, context, candidate(input)),
		).toMatchObject({
			status: "rejected",
			reason: "already_in_memory",
			message: expect.stringContaining(MEMORY_A),
		});
		for (const patch of [
			// A correction names the memory.
			{ recalled_ids: [MEMORY_A], replaces: MEMORY_A },
			// The user stated something new about the same name.
			{
				evidence: [
					{
						type: "user_statement",
						observation: "The team decided to retry LedgerStaleError.",
					},
				],
			},
		])
			expect(
				await proposeCandidate(
					fixture.runtime,
					context,
					candidate({ ...input, ...patch }),
				),
			).toMatchObject({ status: "staged" });
	});

	it("adds the schema version and the recalled IDs that the tool does not ask for", async () => {
		const { runtime, repository } = await recalledTurn();
		const {
			schema_version: _version,
			recalled_ids: _ids,
			...input
		} = candidate({ replaces: MEMORY_A });
		expect(
			await proposeCandidate(runtime, session(repository.path), input),
		).toMatchObject({ status: "staged" });
		const [entry] = await listStaged(runtime, "claude-1");
		expect(entry).toMatchObject({
			intent: "replace",
			candidate: { schema_version: 1, recalled_ids: [MEMORY_A] },
		});
	});

	it.each([
		["another schema version", { schema_version: 2 }, "invalid_candidate"],
		[
			"IDs that this turn did not recall",
			{ recalled_ids: [MEMORY_B] },
			"recalled_ids_unknown",
		],
		[
			"a learning equal to an injected snippet",
			{ learning: SNIPPET.conclusion, recalled_ids: [MEMORY_A] },
			"injected_fact",
		],
		[
			"evidence that only repeats recalled text",
			{
				recalled_ids: [MEMORY_A],
				evidence: [{ type: "user_statement", observation: SNIPPET.conclusion }],
			},
			"recalled_only_evidence",
		],
		["an unknown field", { extra: true }, "invalid_candidate"],
	])("rejects %s", async (_name, patch, reason) => {
		const { runtime, repository } = await recalledTurn();
		expect(
			await proposeCandidate(
				runtime,
				session(repository.path),
				candidate(patch),
			),
		).toMatchObject({ status: "rejected", reason });
	});

	it("accepts an evidence item with empty or foreign fields of the tool schema", async () => {
		const { runtime, repository } = await recalledTurn();
		const input = candidate({
			replaces: "",
			evidence: [
				{
					type: "user_statement",
					observation: "The user said so.",
					command: "",
					outcome: "pass",
					sha: "",
				},
			],
		});
		expect(
			await proposeCandidate(runtime, session(repository.path), input),
		).toMatchObject({ status: "staged" });
		const [entry] = await listStaged(runtime, "claude-1");
		expect(entry?.candidate.evidence).toEqual([
			{ type: "user_statement", observation: "The user said so." },
		]);
		expect(entry?.intent).toBe("create");
	});

	it("names the wrong key of a rejected candidate, and never its value", async () => {
		const { runtime, repository } = await recalledTurn();
		/** Issues of a candidate with `patch`. */
		const issues = async (patch: Record<string, unknown>) => {
			const result = await proposeCandidate(
				runtime,
				session(repository.path),
				candidate(patch),
			);
			return result.status === "rejected" ? result.issues : undefined;
		};
		expect(await issues({ extra: "secret value" })).toEqual([
			"extra: unrecognized_keys",
		]);
		expect(
			await issues({
				evidence: [{ type: "user_statement", observation: "x", quote: "y" }],
			}),
		).toEqual(["evidence.0.quote: unrecognized_keys"]);
		expect(await issues({ ["a long key ".repeat(9)]: 1 })).toEqual([
			": unrecognized_keys",
		]);
		expect(
			await issues({ evidence: [{ type: "commit", observation: "x" }] }),
		).toEqual(["evidence.0.sha: invalid_type"]);
	});

	it("rejects secret shapes and does not echo them", async () => {
		const { runtime, repository } = await recalledTurn();
		const secret = `ghp_${"aB3".repeat(12)}`;
		const result = await proposeCandidate(
			runtime,
			session(repository.path),
			candidate({ learning: `Use ${secret} for the API.` }),
		);
		expect(result).toEqual({
			status: "rejected",
			reason: "unsafe_text",
			field: "learning",
		});
		expect(JSON.stringify(result)).not.toContain(secret);
		expect(await listStaged(runtime, "claude-1")).toHaveLength(0);
	});

	it(
		"stages at most 32 candidates per session",
		async () => {
			const { runtime, repository } = await recalledTurn();
			for (let index = 0; index < 32; index += 1)
				expect(
					await proposeCandidate(
						runtime,
						session(repository.path),
						candidate({ learning: `Fact number ${index}.` }),
					),
				).toMatchObject({ status: "staged" });
			expect(
				await proposeCandidate(runtime, session(repository.path), candidate()),
			).toEqual({ status: "rejected", reason: "staging_full" });
			expect(
				await proposeCandidate(
					runtime,
					session(repository.path, "claude-2", "session-0002"),
					candidate(),
				),
			).toEqual({ status: "rejected", reason: "no_turn" });
		},
		STAGING_LOOP_TIMEOUT_MS,
	);

	it("refuses when the repository is not bound", async () => {
		const { path } = await makeRepository();
		const runtime = await testRuntime();
		expect(await proposeCandidate(runtime, session(path), candidate())).toEqual(
			{
				status: "rejected",
				reason: "memory_unavailable",
			},
		);
	});
});

describe("proposeCandidate provenance and limits", () => {
	/** Third fixture memory ID. */
	const MEMORY_C = "0193b2c4-1a2b-7abc-8def-0123456789cc";

	it("fills recalled_ids with every ID that this turn recalled", async () => {
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					SNIPPET,
					{ ...SNIPPET, memory_id: MEMORY_B, conclusion: "Second." },
					{ ...SNIPPET, memory_id: MEMORY_C, conclusion: "Third." },
				]),
		});
		const context = session(fixture.repository.path);
		await automaticRecall(fixture.runtime, {
			...context,
			turnId: "turn-1",
			prompt: "check normalizeGitRemote",
			startedAt: freezeMonotonic(fixture.runtime),
		});
		expect(
			await proposeCandidate(fixture.runtime, context, candidate()),
		).toMatchObject({ status: "staged" });
		const [entry] = await listStaged(fixture.runtime, "claude-1");
		expect(entry?.recalled_ids).toEqual([MEMORY_A, MEMORY_B, MEMORY_C]);
	});

	it.each([
		["conclusion", SNIPPET.conclusion],
		["condition", SNIPPET.condition],
	])(
		"rejects a learning equal to the %s of a snippet of an earlier turn",
		async (_field, learning) => {
			let calls = 0;
			const fixture = await enrolledService({
				"POST /memory/v1/recall": () => {
					calls += 1;
					return recallReply(calls === 1 ? [SNIPPET] : []);
				},
			});
			const context = session(fixture.repository.path);
			for (const turnId of ["turn-1", "turn-2"])
				await automaticRecall(fixture.runtime, {
					...context,
					turnId,
					prompt: "check normalizeGitRemote",
					startedAt: freezeMonotonic(fixture.runtime),
				});
			expect(
				await proposeCandidate(
					fixture.runtime,
					context,
					candidate({ learning }),
				),
			).toEqual({ status: "rejected", reason: "injected_fact" });
		},
	);

	it(
		"counts every candidate that the session staged, also after a flush",
		async () => {
			const fixture = await enrolledService({
				"POST /memory/v1/recall": () => recallReply([]),
				"POST /memory/v1/capture": () => ({
					status: 200,
					body: {
						result: "created",
						memory_id: MEMORY_A,
						etag: `"${EPOCH}.1"`,
					},
				}),
			});
			const context = session(fixture.repository.path);
			await automaticRecall(fixture.runtime, {
				...context,
				turnId: "turn-1",
				prompt: "check normalizeGitRemote",
				startedAt: freezeMonotonic(fixture.runtime),
			});
			for (let index = 0; index < 32; index += 1)
				expect(
					await proposeCandidate(
						fixture.runtime,
						context,
						candidate({ learning: `Fact number ${index}.` }),
					),
				).toMatchObject({ status: "staged" });
			const report = await flushStaged(fixture.runtime, context, {
				budgetMs: 10_000,
			});
			expect(report.acknowledged.created).toBe(32);
			expect(await listStaged(fixture.runtime, "claude-1")).toHaveLength(0);
			expect(
				await proposeCandidate(fixture.runtime, context, candidate()),
			).toEqual({ status: "rejected", reason: "staging_full" });
		},
		STAGING_LOOP_TIMEOUT_MS,
	);
});

describe("proposeCandidate staging failure", () => {
	it(
		"refuses without a slot when the staging write fails",
		async () => {
			const { runtime, repository } = await recalledTurn();
			const context = session(repository.path);
			for (let index = 0; index < 31; index += 1)
				expect(
					await proposeCandidate(
						runtime,
						context,
						candidate({ learning: `Fact number ${index}.` }),
					),
				).toMatchObject({ status: "staged" });
			const file = join(runtime.directories.state, "staging", "claude-1.json");
			const saved = await readFile(file, "utf8");
			const copy = `${file}.copy`;
			await writeFile(copy, saved);
			await rm(file);
			await symlink(copy, file);
			expect(
				await proposeCandidate(
					runtime,
					context,
					candidate({ learning: "Late." }),
				),
			).toEqual({ status: "rejected", reason: "staging_failed" });
			await rm(file);
			await writeFile(file, saved, { mode: 0o600 });
			expect(
				await proposeCandidate(
					runtime,
					context,
					candidate({ learning: "Last." }),
				),
			).toMatchObject({ status: "staged" });
			expect(
				await proposeCandidate(
					runtime,
					context,
					candidate({ learning: "Over." }),
				),
			).toEqual({ status: "rejected", reason: "staging_full" });
		},
		STAGING_LOOP_TIMEOUT_MS,
	);
});

describe("observeTest", () => {
	it("keeps only the command and the outcome, at most 64 rows", async () => {
		const { runtime, repository } = await recalledTurn();
		for (let index = 0; index < 70; index += 1)
			await observeTest(runtime, session(repository.path), {
				command: `bun test case-${index}`,
				outcome: "pass",
			});
		const { readSession } = await import("@memory-core/session");
		const state = await readSession(runtime, "claude-1");
		expect(state?.tests).toHaveLength(64);
		expect(state?.tests[0]).toEqual({
			command: "bun test case-6",
			outcome: "pass",
			turn: "turn-1",
		});
	});
});
