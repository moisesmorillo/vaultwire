import { env, runInDurableObject } from "cloudflare:test";
import type { MemoryOwnerState, OwnerApiMemory } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	approveMemoryConsent,
	call,
	handshake,
	issueMemoryToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	ownerAssertion,
	projectIdOf,
	readOwnerMemory,
	registerClient,
	SESSION,
	sendOwnerChange,
	sendOwnerMemoryAction,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { createOwnerHandler } from "@worker/transport/owner";
import type { OwnerApiMemoryGateway } from "@worker/transport/owner-api-memory";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Synthetic remote of the enrolled project. */
const REMOTE = "git@github.com:org/repo.git";

/** Isolated memory environment, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Owner state of the test Vault. Throws when the read is refused. */
async function stateOf(bindings: Env): Promise<MemoryOwnerState> {
	const state = await vaultOf(bindings).readMemoryOwnerState("synthetic-owner");
	if (!state) throw new Error("owner state refused");
	return state;
}

/** Issue one adapter token for {@link REMOTE}, bound to a new project. */
async function enroll(bindings: Env): Promise<string> {
	const token = await issueMemoryToken(
		bindings,
		await registerClient(bindings),
		{ scope: "memory:recall memory:capture", remote: REMOTE, project: "new" },
	);
	return token.access_token;
}

/** Approve a project without a live grant and return its ID. */
async function idleProject(bindings: Env): Promise<string> {
	await approveMemoryConsent(bindings, await registerClient(bindings), {
		scope: "memory:recall",
		remote: REMOTE,
		project: "new",
	});
	return projectIdOf(bindings, "github.com/org/repo");
}

/** Run SQL in the test Vault. */
async function sql(
	bindings: Env,
	statement: string,
	...values: SqlStorageValue[]
) {
	return runInDurableObject(vaultOf(bindings), (_instance, durable) =>
		durable.storage.sql.exec(statement, ...values).toArray(),
	);
}

/** Seed one open conflict record and return its ID. */
async function seedConflict(
	bindings: Env,
	projectId: string,
	path: string,
	number = 1,
): Promise<string> {
	const id = `01890000-0000-7000-8000-${String(number).padStart(12, "0")}`;
	await sql(
		bindings,
		"INSERT INTO memory_conflicts VALUES (?, ?, ?, 'open', 'client', ?, 1000, NULL)",
		id,
		projectId,
		path,
		`key-${number}`,
	);
	return id;
}

/** Seed one live text file without a publication. */
async function seedFile(bindings: Env, path: string): Promise<void> {
	await sql(
		bindings,
		"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, deleted, updated_at, origin) VALUES (?, ?, 1, 1, ?, 1, 'text', 'x', 0, 1, 'test')",
		path,
		path.toLowerCase(),
		"0".repeat(64),
	);
}

/** Memory facts that the owner API gives for the memory screen. */
async function view(bindings: Env): Promise<OwnerApiMemory> {
	const opened = await readOwnerMemory(bindings, await ownerAssertion());
	expect(opened.response.status).toBe(200);
	if (!opened.view) throw new Error("the memory state has no body");
	return opened.view;
}

/** An owner action without the revision. {@link sendOwnerMemoryAction} adds the current one. */
type Action = Record<string, unknown> & { action: string };

/** Send one action at the current revision and expect that the server applied it. */
async function apply(
	bindings: Env,
	action: Action,
	confirmZero = false,
): Promise<void> {
	const response = await sendOwnerMemoryAction(bindings, action, confirmZero);
	expect([action.action, response.status]).toEqual([action.action, 200]);
}

/** Status, code and message of one refused change. */
async function refusalOf(
	response: Response,
): Promise<[number, string, string]> {
	const body = (await response.json()) as { code: string; message: string };
	return [response.status, body.code, body.message];
}

describe("owner memory state of the API", () => {
	it("gives every fact of the memory screen and has no action for record deletion or promotion", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const memory = await view(bindings);
		expect(memory.state.projects).toHaveLength(1);
		expect(memory.state.grants).toHaveLength(1);
		expect(memory.state.budget).toEqual({
			daily_recalls: 1000,
			monthly_recalls: 25000,
		});
		expect(memory.budget_source).toBe("default");
		expect(memory.issues.issues).toEqual([]);
		expect(memory.conflicts).toEqual([]);
		expect(memory.quarantine).toEqual({ paths: [], more: false });
		expect(memory.imports).toEqual({});
		for (const action of ["promote_record", "delete_records"])
			expect(
				await refusalOf(await sendOwnerMemoryAction(bindings, { action })),
			).toEqual([400, "invalid_action", "The form is not valid."]);
		expect((await stateOf(bindings)).owner_revision).toBe(
			memory.state.owner_revision,
		);
	});

	it("gives issues, conflicts and quarantine files, and stored text as exact data", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const project = (await stateOf(bindings)).projects[0]?.project_id ?? "";
		const hostile = `<script>alert("x")</script>'&`;
		await sql(
			bindings,
			"UPDATE client_generations SET name = ?",
			`client ${hostile}`,
		);
		await sql(
			bindings,
			"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES ('i1', 'invalid', NULL, ?, 'open', 1, NULL), ('i2', 'capacity', ?, ?, 'open', 2, NULL)",
			`issue ${hostile}`,
			project,
			`${project}:conflicts`,
		);
		await seedConflict(bindings, project, `conflict ${hostile}`);
		await seedFile(bindings, `Agents/Memory/quarantine/file ${hostile}.md`);
		await seedFile(bindings, "Agents/Memory/quarantine0.md");
		const opened = await readOwnerMemory(bindings, await ownerAssertion());
		// JSON with `nosniff` cannot run as a document. The console writes each value as text.
		expect(opened.response.headers.get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(opened.response.headers.get("x-content-type-options")).toBe(
			"nosniff",
		);
		const memory = opened.view;
		expect(memory?.state.grants[0]?.client_name).toBe(`client ${hostile}`);
		expect(memory?.issues.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "invalid",
					subject: `issue ${hostile}`,
				}),
				// The console says that replacements stopped for this project.
				expect.objectContaining({
					kind: "capacity",
					scope: project,
					subject: `${project}:conflicts`,
				}),
			]),
		);
		expect(memory?.conflicts).toEqual([
			expect.objectContaining({
				project_id: project,
				path: `conflict ${hostile}`,
			}),
		]);
		expect(memory?.quarantine.paths).toEqual([
			`Agents/Memory/quarantine/file ${hostile}.md`,
		]);
	});

	it("bounds the quarantine list and says that more files exist", async () => {
		const bindings = memoryEnv();
		for (let n = 100; n < 165; n += 1)
			await seedFile(bindings, `Agents/Memory/quarantine/${n}.md`);
		const { quarantine } = await view(bindings);
		expect(quarantine.paths).toContain("Agents/Memory/quarantine/163.md");
		expect(quarantine.paths).not.toContain("Agents/Memory/quarantine/164.md");
		expect(quarantine.more).toBe(true);
	});

	it("gives the state only on the service origin", async () => {
		const bindings = memoryEnv();
		const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
		for (const path of ["/owner/api/v1/memory", "/owner/memory"]) {
			expect(
				(await call(bindings, path, { headers }, "https://other.test")).status,
			).toBe(404);
			// The Worker entry refuses the other host first, so this handler runs alone.
			const readMemoryAdminView = vi.fn(async () => null);
			const handler = createOwnerHandler(
				() => {
					throw new Error("the registry must not run");
				},
				undefined,
				undefined,
				undefined,
				() => ({ readMemoryAdminView }) as unknown as OwnerApiMemoryGateway,
			);
			const response = await handler.fetch?.(
				new Request(`https://other.test${path}`, { headers }) as Request<
					unknown,
					IncomingRequestCfProperties
				>,
				bindings,
				{} as ExecutionContext,
			);
			expect(response?.status).toBe(404);
			expect(readMemoryAdminView).not.toHaveBeenCalled();
		}
	});

	it("says in the session whether memory is on, so the console shows its navigation", async () => {
		for (const enabled of [true, false]) {
			const response = await call(memoryEnv(enabled), "/owner/api/v1/session", {
				headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
			});
			expect(await response.json()).toMatchObject({ memory_enabled: enabled });
		}
	});
});

/** One action of each kind with valid values for an enrolled vault. */
async function actions(bindings: Env): Promise<Action[]> {
	const { projects, grants } = await stateOf(bindings);
	const project = projects[0]?.project_id ?? "";
	const grant = grants[0]?.grant_id ?? "";
	const conflict = await seedConflict(bindings, project, "conflict.md");
	return [
		{
			action: "set_semantic_budget",
			budget: { daily_recalls: 5, monthly_recalls: 50 },
		},
		{ action: "resolve_conflict", conflict_id: conflict },
		{
			action: "set_grant_controls",
			grant_id: grant,
			capture_enabled: false,
			recall_enabled: true,
		},
		{ action: "set_project_state", project_id: project, state: "suspended" },
		{ action: "withdraw_alias", remote_key: "github.com/org/repo" },
		{ action: "revoke_client", grant_id: grant },
		{ action: "delete_project", project_id: project },
	];
}

describe("owner memory actions on the facts that the API lists", () => {
	it("turns each switch of one machine off and on, and changes no other switch", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		const second = await registerClient(bindings);
		await issueMemoryToken(bindings, second, {
			scope: "memory:recall memory:capture",
			remote: REMOTE,
			project: projectId,
		});
		/** Switch values of both machines, the second client first. */
		const switches = async () => {
			const { grants } = await stateOf(bindings);
			return [
				...grants.filter((grant) => grant.client_id === second),
				...grants.filter((grant) => grant.client_id !== second),
			].map((grant) => [grant.capture_enabled, grant.recall_enabled]);
		};
		for (const [name, expected] of [
			["capture_enabled", [false, true]],
			["recall_enabled", [false, false]],
			["capture_enabled", [true, false]],
			["recall_enabled", [true, true]],
		] as const) {
			// The console sends both switches of the listed grant with one value inverted.
			const listed = (await view(bindings)).state.grants.find(
				(grant) => grant.client_id === second,
			);
			if (!listed) throw new Error("the grant is not listed");
			await apply(bindings, {
				action: "set_grant_controls",
				grant_id: listed.grant_id,
				capture_enabled: listed.capture_enabled,
				recall_enabled: listed.recall_enabled,
				[name]: !listed[name],
			});
			expect(await switches()).toEqual([expected, [true, true]]);
		}
	});

	it("suspends, resumes and deletes the project of the row", async () => {
		const bindings = memoryEnv();
		const first = await idleProject(bindings);
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/two.git",
			project: "new",
		});
		const second = await projectIdOf(bindings, "github.com/org/two");
		/** State of each project by ID. */
		const states = async () =>
			Object.fromEntries(
				(await stateOf(bindings)).projects.map((project) => [
					project.project_id,
					project.state,
				]),
			);
		expect(
			(await view(bindings)).state.projects.map((p) => p.project_id).sort(),
		).toEqual([first, second].sort());
		for (const id of [first, second]) {
			const action = { action: "set_project_state", project_id: id };
			await apply(bindings, { ...action, state: "suspended" });
			expect(await states()).toEqual({
				[first]: "active",
				[second]: "active",
				[id]: "suspended",
			});
			await apply(bindings, { ...action, state: "active" });
			expect(await states()).toEqual({ [first]: "active", [second]: "active" });
		}
		await apply(bindings, { action: "delete_project", project_id: second });
		expect(await states()).toEqual({ [first]: "active" });
	});

	it("withdraws the alias of the item", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/two.git",
			project,
		});
		const aliases = (await view(bindings)).state.projects[0]?.aliases ?? [];
		expect(aliases).toHaveLength(2);
		const last = aliases[1];
		if (!last) throw new Error("second alias is missing");
		await apply(bindings, {
			action: "withdraw_alias",
			remote_key: last.remote_key,
		});
		expect(
			(await stateOf(bindings)).projects[0]?.aliases
				.filter((alias) => alias.state === "active")
				.map((alias) => alias.remote_key),
		).toEqual([aliases[0]?.remote_key]);
	});

	it("resolves the conflict of the item", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		await seedConflict(bindings, project, "first.md", 1);
		await seedConflict(bindings, project, "second.md", 2);
		const listed = (await view(bindings)).conflicts.find(
			(conflict) => conflict.path === "first.md",
		);
		await apply(bindings, {
			action: "resolve_conflict",
			conflict_id: listed?.conflict_id,
		});
		expect(
			await sql(
				bindings,
				"SELECT path FROM memory_conflicts WHERE state = 'open'",
			),
		).toEqual([{ path: "second.md" }]);
		expect((await view(bindings)).conflicts.map((c) => c.path)).toEqual([
			"second.md",
		]);
	});

	it("revokes the machine of the row and runs the provider cleanup", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const second = await registerClient(bindings);
		await issueMemoryToken(bindings, second, {
			scope: "memory:recall",
			remote: REMOTE,
			project: await projectIdOf(bindings, "github.com/org/repo"),
		});
		const { grants } = (await view(bindings)).state;
		const target = grants.find((grant) => grant.client_id === second);
		const kept = grants.find((grant) => grant.client_id !== second);
		if (!target || !kept) throw new Error("test grants are missing");
		/** Provider grant and token keys that name `grantId`. */
		const providerKeys = async (grantId: string) =>
			(await bindings.OAUTH_KV?.list())?.keys.filter((key) =>
				key.name.includes(grantId),
			) ?? [];
		expect(await providerKeys(target.grant_id)).not.toEqual([]);
		await apply(bindings, {
			action: "revoke_client",
			grant_id: target.grant_id,
		});
		expect(
			(await stateOf(bindings)).grants.map((grant) => grant.grant_id),
		).toEqual([kept.grant_id]);
		expect(await providerKeys(target.grant_id)).toEqual([]);
		expect(await providerKeys(kept.grant_id)).not.toEqual([]);
		expect(
			await sql(
				bindings,
				"SELECT cleanup_pending FROM client_grants WHERE grant_id = ?",
				target.grant_id,
			),
		).toEqual([{ cleanup_pending: 0 }]);
	});

	it("saves the listed budget again, and then a typed budget", async () => {
		const bindings = memoryEnv();
		const listed = (await view(bindings)).state.budget;
		await apply(bindings, { action: "set_semantic_budget", budget: listed });
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 1_000,
			monthly_recalls: 25_000,
		});
		expect((await view(bindings)).budget_source).toBe("owner");
		await apply(bindings, {
			action: "set_semantic_budget",
			budget: { daily_recalls: 7, monthly_recalls: 70 },
		});
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 7,
			monthly_recalls: 70,
		});
	});
});

describe("owner memory actions", () => {
	it("applies each action once at the observed owner revision", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		for (const action of await actions(bindings)) {
			const before = (await stateOf(bindings)).owner_revision;
			const response = await sendOwnerMemoryAction(bindings, action);
			expect([action.action, response.status]).toEqual([action.action, 200]);
			expect(await response.json()).toEqual({ owner_revision: before + 1 });
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect((await stateOf(bindings)).owner_revision).toBe(before + 1);
		}
		expect((await stateOf(bindings)).projects).toEqual([]);
	});

	it("refuses a stale or missing revision and keeps the current state", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const list = await actions(bindings);
		const before = await stateOf(bindings);
		for (const action of list)
			for (const [revision, status, code, message] of [
				[
					before.owner_revision - 1,
					412,
					"stale_revision",
					"The memory state changed. Review it and try again.",
				],
				[undefined, 400, "invalid", "The form is not valid."],
				["1e1", 400, "invalid", "The form is not valid."],
				[1.5, 400, "invalid", "The form is not valid."],
			] as const) {
				const response = await sendOwnerChange(bindings, "/memory/actions", {
					action: { ...action, expected_owner_revision: revision },
				});
				// A budget with a bad revision gets the budget message. Each other action gets this one.
				const expected =
					code === "invalid" && action.action === "set_semantic_budget"
						? [400, "invalid_budget", expect.any(String)]
						: [status, code === "invalid" ? "invalid_action" : code, message];
				expect([action.action, ...(await refusalOf(response))]).toEqual([
					action.action,
					...expected,
				]);
				expect(response.headers.get("cache-control")).toBe("no-store");
			}
		expect(await stateOf(bindings)).toEqual(before);
		// The console reads the state again after a refusal and gets the current revision.
		expect((await view(bindings)).state.owner_revision).toBe(
			before.owner_revision,
		);
	});

	it("refuses another origin, no Access assertion and a used CSRF value", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const list = await actions(bindings);
		const before = await stateOf(bindings);
		const assertion = await ownerAssertion();
		for (const action of list) {
			const state = await call(bindings, "/owner/api/v1/csrf", {
				method: "POST",
				headers: { "Cf-Access-Jwt-Assertion": assertion, origin: ORIGIN },
			});
			const opened = {
				csrf: ((await state.json()) as { csrf: string }).csrf,
				cookie: state.headers.get("set-cookie")?.split(";")[0] ?? "",
			};
			/** Send the action with changed headers and the CSRF value `csrf`. */
			const post = (headers: Record<string, string>, csrf = opened.csrf) =>
				call(bindings, "/owner/api/v1/memory/actions", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: ORIGIN,
						cookie: opened.cookie,
						"Cf-Access-Jwt-Assertion": assertion,
						"x-vaultwire-csrf": csrf,
						...headers,
					},
					body: JSON.stringify({
						action: { ...action, expected_owner_revision: 999 },
					}),
				});
			expect((await post({ origin: "https://evil.test" })).status).toBe(403);
			expect((await post({ "Cf-Access-Jwt-Assertion": "" })).status).toBe(401);
			expect((await post({}, crypto.randomUUID())).status).toBe(403);
			expect((await post({})).status).toBe(412);
			expect(await refusalOf(await post({}))).toEqual([
				403,
				"csrf_rejected",
				"Invalid owner form",
			]);
		}
		expect(await stateOf(bindings)).toEqual(before);
	});

	it("changes one kill switch and keeps the other", async () => {
		const bindings = memoryEnv();
		const token = await enroll(bindings);
		const grant = (await stateOf(bindings)).grants[0]?.grant_id ?? "";
		const controls = { action: "set_grant_controls", grant_id: grant };
		await apply(bindings, {
			...controls,
			capture_enabled: false,
			recall_enabled: true,
		});
		expect((await stateOf(bindings)).grants[0]).toMatchObject({
			capture_enabled: false,
			recall_enabled: true,
		});
		const body = { remote: REMOTE, session: SESSION };
		expect((await handshake(bindings, token, body)).status).toBe(200);
		await apply(bindings, {
			...controls,
			capture_enabled: true,
			recall_enabled: false,
		});
		const refused = await handshake(bindings, token, body);
		expect(await refused.json()).toMatchObject({ error: "grant_disabled" });
		const invalid = await sendOwnerMemoryAction(bindings, {
			...controls,
			capture_enabled: "yes",
			recall_enabled: true,
		});
		expect(invalid.status).toBe(400);
	});

	it("keeps a revocation when the provider cleanup fails", async () => {
		const bindings = memoryEnv();
		const token = await enroll(bindings);
		const grant = (await stateOf(bindings)).grants[0]?.grant_id ?? "";
		const kv = bindings.OAUTH_KV;
		if (!kv) throw new Error("test KV is missing");
		const failing = new Proxy(kv, {
			/** Make every KV `delete` throw. Other members pass through. */
			get(target, property) {
				if (property === "delete")
					return async () => {
						throw new Error("synthetic KV failure");
					};
				const value = Reflect.get(target, property);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const response = await sendOwnerMemoryAction(
			{ ...bindings, OAUTH_KV: failing },
			{ action: "revoke_client", grant_id: grant },
		);
		expect(response.status).toBe(200);
		expect((await stateOf(bindings)).grants).toEqual([]);
		expect(
			await sql(
				bindings,
				"SELECT cleanup_pending FROM client_grants WHERE grant_id = ?",
				grant,
			),
		).toEqual([{ cleanup_pending: 1 }]);
		expect(
			(await handshake(bindings, token, { remote: REMOTE, session: SESSION }))
				.status,
		).toBe(401);
	});

	it("sets a budget, and needs a confirmation for a new zero", async () => {
		const bindings = memoryEnv();
		const zero = {
			action: "set_semantic_budget",
			budget: { daily_recalls: 0, monthly_recalls: 0 },
		};
		const refused = await sendOwnerMemoryAction(bindings, zero);
		expect(await refusalOf(refused)).toEqual([
			400,
			"confirm_zero_required",
			"Confirm the zero budget. Zero stops semantic recall and indexing.",
		]);
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 1_000,
			monthly_recalls: 25_000,
		});
		await apply(bindings, zero, true);
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
		// With these two facts the console says that the owner set the budget and recall is off.
		expect(await view(bindings)).toMatchObject({
			budget_source: "owner",
			state: { budget: { daily_recalls: 0, monthly_recalls: 0 } },
		});
	});

	it("needs the confirmation for a zero daily value, but not when recall is already off", async () => {
		const bindings = memoryEnv();
		const daily = {
			action: "set_semantic_budget",
			budget: { daily_recalls: 0, monthly_recalls: 50 },
		};
		expect((await sendOwnerMemoryAction(bindings, daily)).status).toBe(400);
		expect((await stateOf(bindings)).owner_revision).toBe(0);
		await apply(bindings, daily, true);
		await apply(bindings, {
			action: "set_semantic_budget",
			budget: { daily_recalls: 0, monthly_recalls: 0 },
		});
		expect((await stateOf(bindings)).budget).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
	});

	it.each([
		[5, 4],
		[1.5, 10],
		[-1, 10],
		["", 10],
		["5", 10],
		[null, 10],
		[1, 1000001],
	])("refuses the budget %s and %s", async (daily, monthly) => {
		const bindings = memoryEnv();
		const response = await sendOwnerMemoryAction(bindings, {
			action: "set_semantic_budget",
			budget: { daily_recalls: daily, monthly_recalls: monthly },
		});
		expect(await refusalOf(response)).toEqual([
			400,
			"invalid_budget",
			expect.stringContaining("Write whole numbers from 0 through 1000000"),
		]);
		expect((await stateOf(bindings)).owner_revision).toBe(0);
	});

	it("names a target that is gone or busy", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const project = (await stateOf(bindings)).projects[0]?.project_id ?? "";
		for (const [action, status, code, message] of [
			[
				{ action: "delete_project", project_id: project },
				409,
				"project_in_use",
				"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first.",
			],
			[
				{ action: "revoke_client", grant_id: "absent" },
				404,
				"grant_gone",
				"The grant is no longer live.",
			],
			[
				{
					action: "resolve_conflict",
					conflict_id: "01890000-0000-7000-8000-000000000009",
				},
				404,
				"conflict_gone",
				"The conflict is no longer open.",
			],
		] as const) {
			const response = await sendOwnerMemoryAction(bindings, action);
			expect(await refusalOf(response)).toEqual([
				status,
				code,
				expect.stringContaining(message),
			]);
		}
	});
});

describe("memory conflict resolution", () => {
	it("keeps the note, and lets the owner delete the project after the last conflict", async () => {
		const bindings = memoryEnv();
		const project = await idleProject(bindings);
		const path = "Agents/Memory/repos/github.com/org/repo/conflicts/a.md";
		await seedFile(bindings, path);
		const first = await seedConflict(bindings, project, path, 1);
		const second = await seedConflict(bindings, project, "b.md", 2);
		const files = await sql(bindings, "SELECT * FROM files");
		const remove = { action: "delete_project", project_id: project };
		for (const id of [first, second]) {
			expect((await sendOwnerMemoryAction(bindings, remove)).status).toBe(409);
			await apply(bindings, { action: "resolve_conflict", conflict_id: id });
		}
		expect(
			await sql(
				bindings,
				"SELECT COUNT(*) AS n FROM memory_conflicts WHERE state = 'resolved' AND resolved_at IS NOT NULL",
			),
		).toEqual([{ n: 2 }]);
		expect(await sql(bindings, "SELECT * FROM files")).toEqual(files);
		await apply(bindings, remove);
		expect((await stateOf(bindings)).projects).toEqual([]);
		expect(await sql(bindings, "SELECT * FROM memory_conflicts")).toEqual([]);
		expect(await sql(bindings, "SELECT * FROM files")).toEqual(files);
	});
});

describe("owner memory action bodies", () => {
	it("refuses an action with a field that its kind does not have", async () => {
		const bindings = memoryEnv();
		await enroll(bindings);
		const before = await stateOf(bindings);
		for (const body of [
			{
				action: {
					action: "withdraw_alias",
					remote_key: "github.com/org/repo",
					expected_owner_revision: before.owner_revision,
					project_id: before.projects[0]?.project_id,
				},
			},
			{
				action: {
					action: "withdraw_alias",
					remote_key: ["github.com/org/repo", "github.com/org/repo"],
					expected_owner_revision: before.owner_revision,
				},
			},
			{
				action: {
					action: "withdraw_alias",
					remote_key: "github.com/org/repo",
					expected_owner_revision: before.owner_revision,
				},
				other: true,
			},
		]) {
			const response = await sendOwnerChange(bindings, "/memory/actions", body);
			expect((await refusalOf(response)).slice(0, 2)).toEqual([
				400,
				"invalid_action",
			]);
		}
		expect(await stateOf(bindings)).toEqual(before);
	});
});
