import { env } from "cloudflare:test";
import {
	OwnerApiErrorSchema,
	OwnerApiImportResultSchema,
	type OwnerApiMemory,
	type OwnerApiMemoryImport,
	OwnerApiMemoryImportSchema,
	type OwnerApiMemoryRecords,
	OwnerApiMemoryRecordsSchema,
	OwnerApiMemorySchema,
} from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	memoryEnv,
	ORIGIN,
	SESSION,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	capture,
	enrollProject,
	PROJECT_PATH,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import {
	type ApiSession,
	apiGet,
	apiPost,
	openApiSession,
} from "@worker/test-fixtures/owner-api";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Read the memory body. It expects status 200. */
async function memoryOf(session: ApiSession): Promise<OwnerApiMemory> {
	const response = await apiGet(session, "/memory");
	expect(response.status).toBe(200);
	return OwnerApiMemorySchema.parse(await response.json());
}

/** Read the records of one scope. It expects status 200. */
async function recordsOf(
	session: ApiSession,
	scope: string,
): Promise<OwnerApiMemoryRecords> {
	const response = await apiGet(
		session,
		`/memory/records?scope=${encodeURIComponent(scope)}`,
	);
	expect(response.status).toBe(200);
	return OwnerApiMemoryRecordsSchema.parse(await response.json());
}

/** Send one owner action at the current revision. */
async function act(
	session: ApiSession,
	action: Record<string, unknown>,
	extra: Record<string, unknown> = {},
): Promise<Response> {
	const { state } = await memoryOf(session);
	return apiPost(session, "/memory/actions", {
		action: { expected_owner_revision: state.owner_revision, ...action },
		...extra,
	});
}

/** Parse an error body. */
async function errorOf(response: Response) {
	return OwnerApiErrorSchema.parse(await response.json());
}

/** One enrolled project with an open API session. */
async function setup() {
	const bindings: Env = memoryEnv(env);
	const enrolled = await enrollProject(bindings);
	return { bindings, ...enrolled, session: await openApiSession(bindings) };
}

/** Stage one import item and return its ID. */
async function stage(
	bindings: Env,
	token: string,
	learning: string,
	hint: "project" | "general" = "project",
): Promise<string> {
	const response = await call(bindings, "/memory/v1/import", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({
			epoch: await epochOf(bindings),
			session: SESSION,
			item: {
				schema_version: 1,
				kind: "incident",
				condition: "When zebra builds fail",
				learning,
				origin: "claude-code",
				scope_hint: hint,
			},
		}),
	});
	expect(response.status).toBe(200);
	return (await response.json<{ item_id: string }>()).item_id;
}

describe("owner console API for memory administration", () => {
	it("answers 404 for each memory route while memory is off", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		for (const path of [
			"/memory",
			"/memory/records?scope=general",
			`/memory/import?project=${"a".repeat(32)}`,
		]) {
			const response = await apiGet(session, path);
			expect(response.status, path).toBe(404);
			expect((await errorOf(response)).code).toBe("not_found");
		}
		for (const path of [
			"/memory/actions",
			"/memory/records/preview",
			"/memory/records/delete",
			"/memory/import/preview",
			"/memory/import/publish",
		]) {
			const response = await apiPost(session, path, {});
			expect(response.status, path).toBe(404);
		}
	});

	it("checks the origin of each memory change before the owner", async () => {
		const { bindings, session } = await setup();
		for (const path of [
			"/memory/actions",
			"/memory/records/preview",
			"/memory/records/delete",
			"/memory/import/preview",
			"/memory/import/publish",
		]) {
			const crossSite = await call(bindings, `/owner/api/v1${path}`, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": session.assertion,
					Origin: "https://attacker.test",
					"content-type": "application/json",
				},
				body: "{}",
			});
			expect(crossSite.status, path).toBe(403);
			expect((await errorOf(crossSite)).code).toBe("forbidden");
			const anonymous = await call(bindings, `/owner/api/v1${path}`, {
				method: "POST",
				headers: { Origin: ORIGIN, "content-type": "application/json" },
				body: "{}",
			});
			expect(anonymous.status, path).toBe(401);
		}
	});

	it("gives the state of one transaction with the page-only facts", async () => {
		const { bindings, projectId, clientId, session } = await setup();
		await sql(
			bindings,
			"INSERT INTO memory_conflicts VALUES (?, ?, ?, 'open', 'client', 'key-1', 1000, NULL)",
			"01890000-0000-7000-8000-000000000001",
			projectId,
			"Agents/Memory/repos/<b>conflict</b>.md",
		);
		const memory = await memoryOf(session);
		expect(memory.state.projects).toHaveLength(1);
		expect(memory.state.projects[0]).toMatchObject({
			project_id: projectId,
			display_path: PROJECT_PATH,
			state: "active",
			grants: 1,
		});
		expect(memory.state.grants[0]).toMatchObject({
			client_id: clientId,
			capture_enabled: true,
			recall_enabled: true,
		});
		expect(memory.budget_source).toBe("default");
		expect(memory.imports).toEqual({});
		expect(memory.conflicts).toEqual([
			{
				conflict_id: "01890000-0000-7000-8000-000000000001",
				project_id: projectId,
				path: "Agents/Memory/repos/<b>conflict</b>.md",
				created_at: 1000,
			},
		]);
		expect(memory.quarantine).toEqual({ paths: [], more: false });
		expect(memory.issues.issues).toEqual([]);
	});

	it("applies an action one time at the observed revision", async () => {
		const { session } = await setup();
		const before = await memoryOf(session);
		const grant = before.state.grants[0];
		if (!grant) throw new Error("no grant");
		const action = {
			action: "set_grant_controls",
			grant_id: grant.grant_id,
			capture_enabled: false,
			recall_enabled: true,
			expected_owner_revision: before.state.owner_revision,
		};
		const applied = await apiPost(session, "/memory/actions", { action });
		expect(applied.status).toBe(200);
		expect(await applied.json()).toEqual({
			owner_revision: before.state.owner_revision + 1,
		});
		const after = await memoryOf(session);
		expect(after.state.grants[0]).toMatchObject({
			capture_enabled: false,
			recall_enabled: true,
		});
		const stale = await apiPost(session, "/memory/actions", { action });
		expect(stale.status).toBe(412);
		expect(await stale.json()).toEqual({
			code: "stale_revision",
			message: "The memory state changed. Review it and try again.",
		});
	});

	it("names each refusal of an action with its status and message", async () => {
		const { projectId, session } = await setup();
		const malformed = await apiPost(session, "/memory/actions", {
			action: { action: "set_project_state", project_id: projectId },
		});
		expect(malformed.status).toBe(400);
		expect(await malformed.json()).toEqual({
			code: "invalid_action",
			message: "The form is not valid.",
		});
		const budget = await act(session, {
			action: "set_semantic_budget",
			budget: { daily_recalls: 9, monthly_recalls: 3 },
		});
		expect(budget.status).toBe(400);
		expect(await budget.json()).toEqual({
			code: "invalid_budget",
			message:
				"Write whole numbers from 0 through 1000000. The daily budget cannot exceed the monthly budget.",
		});
		const zero = await act(session, {
			action: "set_semantic_budget",
			budget: { daily_recalls: 0, monthly_recalls: 5 },
		});
		expect(zero.status).toBe(400);
		expect(await zero.json()).toEqual({
			code: "confirm_zero_required",
			message:
				"Confirm the zero budget. Zero stops semantic recall and indexing.",
		});
		const confirmed = await act(
			session,
			{
				action: "set_semantic_budget",
				budget: { daily_recalls: 0, monthly_recalls: 5 },
			},
			{ confirm_zero: true },
		);
		expect(confirmed.status).toBe(200);
		expect((await memoryOf(session)).budget_source).toBe("owner");
		// Recall is already off, so another zero needs no confirmation.
		const again = await act(session, {
			action: "set_semantic_budget",
			budget: { daily_recalls: 0, monthly_recalls: 0 },
		});
		expect(again.status).toBe(200);

		const gone: [Record<string, unknown>, string, string][] = [
			[
				{ action: "withdraw_alias", remote_key: "github.com/absent/repo" },
				"alias_gone",
				"The alias is no longer active.",
			],
			[
				{
					action: "set_project_state",
					project_id: "b".repeat(32),
					state: "suspended",
				},
				"project_gone",
				"The project no longer exists.",
			],
			[
				{ action: "delete_project", project_id: "b".repeat(32) },
				"project_gone",
				"The project no longer exists.",
			],
			[
				{ action: "revoke_client", grant_id: "absent-grant" },
				"grant_gone",
				"The grant is no longer live.",
			],
			[
				{
					action: "set_grant_controls",
					grant_id: "absent-grant",
					capture_enabled: true,
					recall_enabled: true,
				},
				"grant_gone",
				"The grant is no longer live.",
			],
			[
				{
					action: "resolve_conflict",
					conflict_id: "01890000-0000-7000-8000-000000000009",
				},
				"conflict_gone",
				"The conflict is no longer open.",
			],
		];
		for (const [action, code, message] of gone) {
			const response = await act(session, action);
			expect(response.status, String(action.action)).toBe(404);
			expect(await response.json()).toEqual({ code, message });
		}
		const busy = await act(session, {
			action: "delete_project",
			project_id: projectId,
		});
		expect(busy.status).toBe(409);
		expect(await busy.json()).toEqual({
			code: "project_in_use",
			message:
				"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first. A project with memory records cannot be deleted yet.",
		});
	});

	it("suspends a project, and revokes the client of a grant", async () => {
		const { projectId, session } = await setup();
		const suspended = await act(session, {
			action: "set_project_state",
			project_id: projectId,
			state: "suspended",
		});
		expect(suspended.status).toBe(200);
		expect((await memoryOf(session)).state.projects[0]?.state).toBe(
			"suspended",
		);
		const memory = await memoryOf(session);
		const revoked = await act(session, {
			action: "revoke_client",
			grant_id: memory.state.grants[0]?.grant_id,
		});
		expect(revoked.status).toBe(200);
		expect((await memoryOf(session)).state.grants).toEqual([]);
	});
});

describe("owner console API for memory records", () => {
	it("lists, previews and deletes records, and refuses a changed selection", async () => {
		const { bindings, token, projectId, session } = await setup();
		const first = await capture(bindings, token, {
			condition: "When the parser test fails",
			learning: "Run the <b>schema</b> generator first.",
		});
		const second = await capture(bindings, token, {
			kind: "decision",
			condition: "When a new table is added",
			learning: "Write the migration by hand.",
		});
		const view = await recordsOf(session, projectId);
		expect(view).toMatchObject({
			scope: projectId,
			label: PROJECT_PATH,
			suspended: false,
			complete: true,
			suppressed: 0,
		});
		expect(view.records.map((record) => record.memory_id).sort()).toEqual(
			[first.memory_id, second.memory_id].sort(),
		);
		const target = view.records.find(
			(record) => record.memory_id === first.memory_id,
		);
		if (!target) throw new Error("no record");
		expect(target.learning).toBe("Run the <b>schema</b> generator first.");
		const selection = {
			scope: projectId,
			epoch: view.epoch,
			items: [{ memory_id: target.memory_id, ledger_rev: target.ledger_rev }],
		};

		const preview = await apiPost(
			session,
			"/memory/records/preview",
			selection,
		);
		expect(preview.status).toBe(200);
		const previewed = OwnerApiMemoryRecordsSchema.parse(await preview.json());
		expect(previewed.records.map((record) => record.memory_id)).toEqual([
			first.memory_id,
		]);
		expect((await recordsOf(session, projectId)).records).toHaveLength(2);

		const empty = await apiPost(session, "/memory/records/delete", {
			...selection,
			items: [],
		});
		expect(empty.status).toBe(400);
		expect(await empty.json()).toEqual({
			code: "invalid_selection",
			message: "Select from 1 through 64 memories.",
		});
		const changed = await apiPost(session, "/memory/records/delete", {
			...selection,
			items: [
				{ memory_id: target.memory_id, ledger_rev: target.ledger_rev + 1 },
			],
		});
		expect(changed.status).toBe(412);
		expect(await changed.json()).toEqual({
			code: "records_changed",
			message:
				"Some of these memories changed or are already deleted. This form deleted nothing. The list shows the current memories.",
		});

		// A used state with current records deletes nothing and says so.
		const used = await session.csrf();
		expect(
			(await session.send("/memory/records/preview", selection, used)).status,
		).toBe(200);
		const replay = await session.send(
			"/memory/records/delete",
			selection,
			used,
		);
		expect(replay.status).toBe(403);
		expect(await replay.json()).toEqual({
			code: "form_used",
			message:
				"This form was already used or is too old, so it deleted nothing. Select the memories again.",
		});
		expect((await recordsOf(session, projectId)).records).toHaveLength(2);

		const deleted = await apiPost(session, "/memory/records/delete", selection);
		expect(deleted.status).toBe(200);
		expect(await deleted.json()).toEqual({ deleted: 1 });
		const after = await recordsOf(session, projectId);
		expect(after.records.map((record) => record.memory_id)).toEqual([
			second.memory_id,
		]);
		// A repeated confirm with a used state says what is true now.
		const repeated = await session.send(
			"/memory/records/delete",
			selection,
			used,
		);
		expect(repeated.status).toBe(412);
	});

	it("refuses an unknown scope and a suspended project", async () => {
		const { bindings, token, projectId, session } = await setup();
		await capture(bindings, token, {
			condition: "When the parser test fails",
			learning: "Run the schema generator first.",
		});
		const unknown = await apiGet(
			session,
			`/memory/records?scope=${"b".repeat(32)}`,
		);
		expect(unknown.status).toBe(404);
		const general = await recordsOf(session, "general");
		expect(general.records).toEqual([]);
		const view = await recordsOf(session, projectId);
		const record = view.records[0];
		if (!record) throw new Error("no record");
		expect(
			(
				await act(session, {
					action: "set_project_state",
					project_id: projectId,
					state: "suspended",
				})
			).status,
		).toBe(200);
		expect((await recordsOf(session, projectId)).suspended).toBe(true);
		const refused = await apiPost(session, "/memory/records/delete", {
			scope: projectId,
			epoch: view.epoch,
			items: [{ memory_id: record.memory_id, ledger_rev: record.ledger_rev }],
		});
		expect(refused.status).toBe(409);
		expect(await refused.json()).toEqual({
			code: "project_suspended",
			message:
				"The project is suspended, so nothing was deleted. Resume the project to delete memories.",
		});
	});
});

describe("owner console API for memory import", () => {
	/** Read the import list of one project. It expects status 200. */
	async function importOf(
		session: ApiSession,
		projectId: string,
	): Promise<OwnerApiMemoryImport> {
		const response = await apiGet(
			session,
			`/memory/import?project=${projectId}`,
		);
		expect(response.status).toBe(200);
		return OwnerApiMemoryImportSchema.parse(await response.json());
	}

	it("lists staged items, previews a selection and publishes it one time", async () => {
		const { bindings, token, projectId, session } = await setup();
		const projectItem = await stage(bindings, token, "Run <b>zebra</b> first.");
		const generalItem = await stage(bindings, token, "Use tabs.", "general");
		expect((await memoryOf(session)).imports).toEqual({ [projectId]: 2 });
		const list = await importOf(session, projectId);
		expect(list.binding).toBeUndefined();
		expect(list.more).toBe(0);
		expect(list.items.map((item) => item.id).sort()).toEqual(
			[projectItem, generalItem].sort(),
		);
		expect(list.items.find((item) => item.id === projectItem)).toMatchObject({
			learning: "Run <b>zebra</b> first.",
			origin: "claude-code",
			hint: "project",
		});
		const selection = {
			project: projectId,
			epoch: list.epoch,
			items: [
				{ id: projectItem, destination: "project" },
				{ id: generalItem, destination: "general" },
			],
		};
		const withBinding = await apiPost(session, "/memory/import/preview", {
			...selection,
			binding: "b".repeat(64),
		});
		expect(withBinding.status).toBe(400);
		expect(await withBinding.json()).toEqual({
			code: "import_invalid",
			message: "Select 1 to 25 items and confirm general memory separately.",
		});
		const preview = await apiPost(session, "/memory/import/preview", selection);
		expect(preview.status).toBe(200);
		const previewed = OwnerApiMemoryImportSchema.parse(await preview.json());
		expect(previewed.binding).toMatch(/^[0-9a-f]{64}$/);
		expect(
			previewed.items.map((item) => [item.id, item.choice]).sort(),
		).toEqual(
			[
				[projectItem, { destination: "project", effect: "published_project" }],
				[generalItem, { destination: "general", effect: "published_general" }],
			].sort(),
		);
		const unconfirmed = await apiPost(session, "/memory/import/publish", {
			...selection,
			binding: previewed.binding,
		});
		expect(unconfirmed.status).toBe(400);
		expect((await errorOf(unconfirmed)).code).toBe("import_invalid");
		const changed = await apiPost(session, "/memory/import/publish", {
			...selection,
			binding: "c".repeat(64),
			confirm_general: true,
		});
		expect(changed.status).toBe(412);
		expect(await changed.json()).toEqual({
			code: "import_changed",
			message:
				"The selection changed, expired or was already processed. Review the current list.",
		});
		const confirmation = {
			...selection,
			binding: previewed.binding,
			confirm_general: true,
		};
		const used = await session.csrf();
		expect(
			(await session.send("/memory/import/preview", selection, used)).status,
		).toBe(200);
		const replay = await session.send(
			"/memory/import/publish",
			confirmation,
			used,
		);
		expect(replay.status).toBe(403);
		expect(await replay.json()).toEqual({
			code: "import_form_used",
			message: "This form expired or was already used.",
		});
		const published = await apiPost(
			session,
			"/memory/import/publish",
			confirmation,
		);
		expect(published.status).toBe(200);
		expect(OwnerApiImportResultSchema.parse(await published.json())).toEqual({
			counts: {
				published_project: 1,
				published_general: 1,
				duplicate: 0,
				retired: 0,
				discarded: 0,
			},
		});
		expect((await importOf(session, projectId)).items).toEqual([]);
		const repeated = await session.send(
			"/memory/import/publish",
			confirmation,
			used,
		);
		expect(repeated.status).toBe(412);
	});

	it("refuses an unknown project and a suspended project", async () => {
		const { bindings, token, projectId, session } = await setup();
		await stage(bindings, token, "Run zebra first.");
		const unknown = await apiGet(
			session,
			`/memory/import?project=${"b".repeat(32)}`,
		);
		expect(unknown.status).toBe(404);
		expect((await errorOf(unknown)).code).toBe("not_found");
		expect(
			(
				await act(session, {
					action: "set_project_state",
					project_id: projectId,
					state: "suspended",
				})
			).status,
		).toBe(200);
		const suspended = await apiGet(
			session,
			`/memory/import?project=${projectId}`,
		);
		expect(suspended.status).toBe(409);
		expect(await suspended.json()).toEqual({
			code: "import_suspended",
			message: "The project is suspended. Nothing changed.",
		});
	});
});
