import { env } from "cloudflare:test";
import { MemoryRecallResultSchema } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	issueVaultToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	ownerAssertion,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	bulkId,
	capture,
	enrollProject,
	type OwnerState,
	openOwnerState,
	openRecords,
	PROJECT_PATH,
	postRecords,
	type RecordSelection,
	seedRecords,
	selectionOf,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Isolated memory environment of this suite, see the fixture. */
function memoryEnv(): Env {
	return memoryEnvOf(env, true);
}

/** The memory that the tests delete. */
const WRONG = {
	condition: "When zebra builds fail",
	learning: "Delete the zebra lock file.",
};
/** A memory that must stay. */
const RIGHT = {
	condition: "When giraffe builds fail",
	learning: "Run the giraffe generator.",
};

/** Enroll a project with {@link WRONG} and the newer {@link RIGHT}. */
async function project(bindings: Env) {
	const enrolled = await enrollProject(bindings);
	const wrong = await capture(bindings, enrolled.token, WRONG);
	const right = await capture(bindings, enrolled.token, RIGHT);
	return { ...enrolled, wrong: wrong.memory_id, right: right.memory_id };
}

/** Read the list and select the records with one of `ids`, at the revisions that the list shows. */
async function select(
	bindings: Env,
	scope: string,
	ids: readonly string[],
): Promise<RecordSelection> {
	const { view } = await openRecords(bindings, scope);
	if (!view) throw new Error("The record list did not load");
	const selection = selectionOf(view);
	return {
		...selection,
		items: selection.items.filter((item) => ids.includes(item.memory_id)),
	};
}

/** A previewed selection: what the console sends to delete it, and what the preview showed. */
interface Preview {
	/** The selection at the revisions of the preview. */
	selection: RecordSelection;
	/** JSON text of the preview. */
	text: string;
	/** A new CSRF state for the confirmation, as the console requests before each change. */
	state: OwnerState;
}

/** Select `ids`, ask for the preview and return what the confirmation sends. */
async function preview(
	bindings: Env,
	scope: string,
	ids: readonly string[],
): Promise<Preview> {
	const shown = await postRecords(
		bindings,
		"preview",
		await select(bindings, scope, ids),
	);
	expect(shown.response.status).toBe(200);
	if (!shown.view) throw new Error("The preview has no body");
	return {
		selection: selectionOf(shown.view),
		text: shown.text,
		state: await openOwnerState(bindings),
	};
}

/** Send the deletion of a preview with the state of that preview. */
function confirmDeletion(
	bindings: Env,
	confirm: Preview,
	headers: Record<string, string> = {},
) {
	return postRecords(
		bindings,
		"delete",
		confirm.selection,
		confirm.state,
		headers,
	);
}

/** Every durable row that a deletion can change. Two equal results mean that nothing changed. */
async function facts(bindings: Env) {
	return [
		await sql(
			bindings,
			"SELECT path, rev, seq, deleted, content, origin FROM files ORDER BY path",
		),
		await sql(bindings, "SELECT * FROM memory_ledger ORDER BY memory_id"),
		await sql(bindings, "SELECT * FROM memory_registry ORDER BY memory_id"),
		await sql(bindings, "SELECT * FROM memory_vector_state ORDER BY vector_id"),
		await sql(bindings, "SELECT * FROM changes ORDER BY seq"),
		await sql(bindings, "SELECT path, rev FROM revisions ORDER BY path, rev"),
		await sql(
			bindings,
			"SELECT * FROM meta WHERE key NOT LIKE 'retention%' ORDER BY key",
		),
	];
}

/** Host turn of the last recall. Each recall uses its own turn, because a turn has a recall limit. */
let turn = 0;

/** Conditions that one deliberate recall of `query` returns. */
async function recalled(
	bindings: Env,
	token: string,
	query: string,
): Promise<string[]> {
	turn += 1;
	const response = await call(bindings, "/memory/v1/recall", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ query, session: SESSION, turn }),
	});
	expect(response.status).toBe(200);
	return MemoryRecallResultSchema.parse(await response.json()).snippets.map(
		(snippet) => snippet.condition,
	);
}

/** Number of live files. */
async function liveFiles(bindings: Env): Promise<unknown> {
	return (
		await sql(
			bindings,
			"SELECT (SELECT COUNT(*) FROM files WHERE deleted = 0) AS counted, CAST(value AS INTEGER) AS stored FROM meta WHERE key = 'live_file_count'",
		)
	)[0];
}

describe("owner memory record deletion", () => {
	it("previews and deletes one memory, and says how many it deleted", async () => {
		const bindings = memoryEnv();
		const { token, projectId, wrong, right } = await project(bindings);
		expect(await recalled(bindings, token, "zebra")).toEqual([WRONG.condition]);
		const before = await facts(bindings);

		const confirm = await preview(bindings, projectId, [wrong]);
		expect(await facts(bindings)).toEqual(before);
		// The preview holds the selected record only. The console adds the effects of a deletion.
		expect(confirm.text).toContain(WRONG.learning);
		expect(confirm.text).not.toContain(RIGHT.learning);
		expect(confirm.selection).toMatchObject({
			scope: projectId,
			items: [{ memory_id: wrong }],
		});

		const [ledger] = await sql(
			bindings,
			"SELECT ledger_rev, path FROM memory_ledger WHERE memory_id = ?",
			wrong,
		);
		const path = String(ledger?.path);
		await sql(
			bindings,
			"INSERT INTO memory_local_vectors SELECT scope, memory_id, vector_id, epoch, rev, 1, zeroblob(4096) FROM memory_vector_state WHERE memory_id = ?",
			wrong,
		);
		const { response, view: deleted } = await confirmDeletion(
			bindings,
			confirm,
		);
		expect(response.status).toBe(200);
		expect(deleted).toEqual({ deleted: 1 });
		const list = await openRecords(bindings, projectId);
		expect(list.text).not.toContain(WRONG.condition);
		expect(list.text).toContain(RIGHT.condition);

		expect(
			await sql(
				bindings,
				"SELECT state, ledger_rev FROM memory_ledger WHERE memory_id = ?",
				wrong,
			),
		).toEqual([
			{ state: "retired", ledger_rev: Number(ledger?.ledger_rev) + 1 },
		]);
		expect(
			await sql(
				bindings,
				"SELECT deleted, content, rev, origin FROM files WHERE path = ?",
				path,
			),
		).toEqual([{ deleted: 1, content: null, rev: 2, origin: "owner-console" }]);
		expect(
			await sql(
				bindings,
				"SELECT op, path, rev, origin FROM changes ORDER BY seq DESC LIMIT 1",
			),
		).toEqual([{ op: "delete", path, rev: 2, origin: "owner-console" }]);
		for (const table of ["memory_registry", "memory_local_vectors"])
			expect(
				await sql(
					bindings,
					`SELECT 1 FROM ${table} WHERE memory_id = ?`,
					wrong,
				),
			).toEqual([]);
		expect(
			await sql(
				bindings,
				"SELECT DISTINCT desired, reconcile_state FROM memory_vector_state WHERE memory_id = ?",
				wrong,
			),
		).toEqual([{ desired: "absent", reconcile_state: "open" }]);
		expect(await recalled(bindings, token, "zebra")).toEqual([]);
		expect(await recalled(bindings, token, "giraffe")).toEqual([
			RIGHT.condition,
		]);
		const live = (await liveFiles(bindings)) as Record<string, number>;
		expect(live.counted).toBe(live.stored);
		expect(right).not.toBe(wrong);
	});

	it("keeps the old text in the history, and a restored note stays out of recall", async () => {
		const bindings = memoryEnv();
		const { token, projectId, wrong } = await project(bindings);
		expect(
			(
				await confirmDeletion(
					bindings,
					await preview(bindings, projectId, [wrong]),
				)
			).response.status,
		).toBe(200);
		const vault = (
			await issueVaultToken(bindings, await registerClient(bindings), ORIGIN)
		).access_token;
		const path = `Agents/Memory/repos/${PROJECT_PATH}/${wrong}.md`;
		const restored = await call(bindings, `/v1/files/${path}:restore`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${vault}`,
				"content-type": "application/json",
				"if-match": `"${await epochOf(bindings)}.2"`,
			},
			body: JSON.stringify({ source_rev: 1 }),
		});
		expect([200, 201]).toContain(restored.status);
		const [file] = await sql(
			bindings,
			"SELECT deleted, content FROM files WHERE path = ?",
			path,
		);
		expect(file?.deleted).toBe(0);
		expect(String(file?.content)).toContain(WRONG.learning);
		expect(
			await sql(
				bindings,
				"SELECT state FROM memory_issues WHERE kind = 'inactive' AND subject = ?",
				path,
			),
		).toEqual([{ state: "open" }]);
		expect(await recalled(bindings, token, "zebra")).toEqual([]);
		expect(await capture(bindings, token, WRONG)).toEqual({
			result: "retired",
		});
	});

	it("deletes 64 memories in one step, and refuses 0 and 65", async () => {
		const bindings = memoryEnv();
		const { projectId } = await enrollProject(bindings);
		await seedRecords(bindings, projectId, 70);
		const all = Array.from({ length: 70 }, (_, index) => bulkId(index + 1));
		const before = await facts(bindings);
		for (const ids of [[], all.slice(0, 65)]) {
			const refused = await postRecords(
				bindings,
				"preview",
				await select(bindings, projectId, ids),
			);
			expect(refused.response.status).toBe(400);
			expect(refused.code).toBe("invalid_selection");
			expect(refused.text).toContain("Select from 1 through 64 memories.");
			const direct = await postRecords(
				bindings,
				"delete",
				await select(bindings, projectId, ids),
			);
			expect([direct.response.status, direct.code]).toEqual([
				400,
				"invalid_selection",
			]);
		}
		expect(await facts(bindings)).toEqual(before);
		const confirm = await preview(bindings, projectId, all.slice(0, 64));
		expect(confirm.selection.items).toHaveLength(64);
		const done = await confirmDeletion(bindings, confirm);
		expect([done.response.status, done.view]).toEqual([200, { deleted: 64 }]);
		expect((await openRecords(bindings, projectId)).view?.records).toHaveLength(
			6,
		);
		const live = (await liveFiles(bindings)) as Record<string, number>;
		expect(live.counted).toBe(live.stored);
	});

	it("refuses a malformed or repeated selection", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const valid = { memory_id: wrong, ledger_rev: 1 };
		const before = await facts(bindings);
		for (const items of [
			[valid, valid],
			[valid, { memory_id: "x", ledger_rev: 1 }],
			[{ memory_id: wrong }],
			[{ memory_id: wrong, ledger_rev: -1 }],
			[{ memory_id: wrong, ledger_rev: 1.1 }],
			[{ memory_id: wrong, ledger_rev: "1" }],
			[{ memory_id: wrong.toUpperCase(), ledger_rev: 1 }],
			[{ ...valid, extra: true }],
		])
			for (const step of ["preview", "delete"] as const) {
				const selection = await select(bindings, projectId, []);
				const { response, code, text } = await postRecords(bindings, step, {
					...selection,
					items,
				});
				expect([items, response.status, code]).toEqual([
					items,
					400,
					"invalid_selection",
				]);
				expect(text).toContain("Select from 1 through 64 memories.");
			}
		expect(await facts(bindings)).toEqual(before);
	});

	it("deletes nothing when one memory changed after the preview", async () => {
		for (const change of [
			"UPDATE memory_ledger SET ledger_rev = ledger_rev + 1 WHERE memory_id = ?",
			"UPDATE memory_ledger SET state = 'superseded' WHERE memory_id = ?",
			// An edit that the projection did not process yet.
			"UPDATE files SET rev = rev + 1 WHERE path LIKE '%' || ? || '.md'",
		]) {
			const bindings = memoryEnv();
			const { projectId, wrong, right } = await project(bindings);
			const confirm = await preview(bindings, projectId, [wrong, right]);
			await sql(bindings, change, wrong);
			const before = await facts(bindings);
			const { response, code, text } = await confirmDeletion(bindings, confirm);
			expect([response.status, code]).toEqual([412, "records_changed"]);
			expect(text).toContain("changed or are already deleted");
			expect(await facts(bindings)).toEqual(before);
		}
	});

	it("refuses an old epoch, another scope, an unknown scope and a suspended project", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		/** Confirm with changed fields and return the status. */
		const confirmWith = async (fields: Partial<RecordSelection>) => {
			const confirm = await preview(bindings, projectId, [wrong]);
			const { response } = await confirmDeletion(bindings, {
				...confirm,
				selection: { ...confirm.selection, ...fields },
			});
			return response.status;
		};
		const before = await facts(bindings);
		const epoch = String(await epochOf(bindings));
		const other = epoch.slice(0, -1) + (epoch.endsWith("0") ? "1" : "0");
		expect(await confirmWith({ epoch: other })).toBe(412);
		expect(await confirmWith({ scope: "general" })).toBe(412);
		expect(await confirmWith({ scope: "0".repeat(32) })).toBe(404);
		expect(await facts(bindings)).toEqual(before);

		const confirm = await preview(bindings, projectId, [wrong]);
		await sql(bindings, "UPDATE memory_projects SET state = 'suspended'");
		const refused = await confirmDeletion(bindings, confirm);
		expect([refused.response.status, refused.code]).toEqual([
			409,
			"project_suspended",
		]);
		expect(refused.text).toContain("Resume the project to delete memories.");
		// The list says that the project is suspended, so the console offers no selection.
		const list = await openRecords(bindings, projectId);
		expect(list.view?.suspended).toBe(true);
		expect(list.text).toContain(WRONG.condition);
		// A preview of a suspended project is refused too.
		expect(
			(await postRecords(bindings, "preview", confirm.selection)).code,
		).toBe("project_suspended");
		expect(await facts(bindings)).toEqual(before);
	});

	it("checks revision, epoch and project state again in the Vault transaction", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong, right } = await project(bindings);
		const { selection: request } = await preview(bindings, projectId, [
			wrong,
			right,
		]);
		const { items } = request;

		const vault = vaultOf(bindings);
		const before = await facts(bindings);
		const [first, second] = items;
		if (!first || !second) throw new Error("two records expected");
		const changed = { ok: false, code: "changed" };
		for (const stale of [
			{
				...request,
				items: [first, { ...second, ledger_rev: second.ledger_rev + 1 }],
			},
			{ ...request, epoch: `a${"0".repeat(31)}` },
			{ ...request, scope: "general" },
		])
			expect(await vault.deleteMemoryRecords("synthetic-owner", stale)).toEqual(
				changed,
			);
		expect(await facts(bindings)).toEqual(before);
		await sql(bindings, "UPDATE memory_projects SET state = 'suspended'");
		expect(await vault.deleteMemoryRecords("synthetic-owner", request)).toEqual(
			{ ok: false, code: "suspended" },
		);
		expect(await facts(bindings)).toEqual(before);
	});

	it("rolls back everything when the projection fails or does not retire a record", async () => {
		for (const action of ["ABORT, 'synthetic'", "IGNORE"]) {
			const bindings = memoryEnv();
			const { projectId, wrong, right } = await project(bindings);
			const confirm = await preview(bindings, projectId, [wrong, right]);
			// The first record passes, so a partial result would show.
			await sql(
				bindings,
				`CREATE TRIGGER synthetic_failure BEFORE UPDATE ON memory_ledger WHEN OLD.memory_id = '${right}' BEGIN SELECT RAISE(${action}); END`,
			);
			const before = await facts(bindings);
			const { response, code } = await confirmDeletion(bindings, confirm);
			expect([response.status, code]).toEqual([503, "unavailable"]);

			expect(await facts(bindings)).toEqual(before);
		}
	});

	it("deletes one time for a repeated confirm, and says that the list changed", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const confirm = await preview(bindings, projectId, [wrong]);
		const both = await Promise.all([
			confirmDeletion(bindings, confirm),
			confirmDeletion(bindings, confirm),
		]);
		const again = await confirmDeletion(bindings, confirm);
		expect(both.map((item) => item.response.status).sort()).toEqual([200, 412]);
		const repeated = both.find((item) => item.response.status === 412);
		for (const item of [repeated, again]) {
			expect(item?.response.status).toBe(412);
			expect(item?.code).toBe("records_changed");
			expect(item?.text).toContain("changed or are already deleted");
			expect(item?.text).not.toContain(WRONG.condition);
		}
		// The console reads the list again after this refusal.
		const list = await openRecords(bindings, projectId);
		expect(list.text).toContain(RIGHT.condition);
		expect(list.text).not.toContain(WRONG.condition);
		expect(
			await sql(bindings, "SELECT 1 FROM changes WHERE op = 'delete'"),
		).toHaveLength(1);
	});

	it("deletes nothing with a used state whose memories are still current", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const selection = await select(bindings, projectId, [wrong]);
		const used = await openOwnerState(bindings);
		expect(
			(await postRecords(bindings, "preview", selection, used)).response.status,
		).toBe(200);
		const before = await facts(bindings);
		// A state without its browser cookie, or without its header, is a state that is not fresh.
		for (const [state, headers] of [
			[used, {}],
			[{ ...used, cookie: "" }, {}],
			[used, { "x-vaultwire-csrf": "" }],
			[{ csrf: "not-a-uuid", cookie: used.cookie }, {}],
		] as const) {
			const { response, code, text } = await postRecords(
				bindings,
				"delete",
				selection,
				state,
				headers,
			);
			expect([response.status, code]).toEqual([403, "form_used"]);
			// The message tells the owner how to recover.
			expect(text).toContain("already used or is too old");
			expect(text).toContain("Select the memories again.");
		}
		expect(await facts(bindings)).toEqual(before);
		expect((await openRecords(bindings, projectId)).text).toContain(
			WRONG.condition,
		);
	});

	it("says that a memory changed before it says that the state is not fresh", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const confirm = await preview(bindings, projectId, [wrong]);
		await sql(
			bindings,
			"UPDATE memory_ledger SET ledger_rev = ledger_rev + 1 WHERE memory_id = ?",
			wrong,
		);
		const before = await facts(bindings);
		for (const step of ["preview", "delete"] as const) {
			const { response, code } = await postRecords(
				bindings,
				step,
				confirm.selection,
				{ ...confirm.state, cookie: "" },
			);
			expect([step, response.status, code]).toEqual([
				step,
				412,
				"records_changed",
			]);
		}
		expect(await facts(bindings)).toEqual(before);
	});

	it("stops a foreign origin, a request without Access and another owner", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const confirm = await preview(bindings, projectId, [wrong]);
		const before = await facts(bindings);
		for (const step of ["preview", "delete"] as const)
			for (const [headers, status] of [
				[{ origin: "https://evil.test" }, 403],
				[{ "Cf-Access-Jwt-Assertion": "x" }, 401],
			] as const) {
				const { response, text } = await postRecords(
					bindings,
					step,
					confirm.selection,
					confirm.state,
					headers,
				);
				expect(response.status).toBe(status);
				expect(text).not.toContain(WRONG.condition);
			}
		expect(
			await vaultOf(bindings).deleteMemoryRecords("other-owner", {
				scope: projectId,
				epoch: confirm.selection.epoch,
				items: [{ memory_id: wrong, ledger_rev: 1 }],
			}),
		).toEqual({ ok: false, code: "not_found" });
		expect(await facts(bindings)).toEqual(before);
	});

	it("gives the deleted count as a number of the answer, never from the address", async () => {
		const bindings = memoryEnv();
		const { projectId } = await project(bindings);
		// An address cannot make the list claim a deletion: the list has no such field.
		const response = await call(
			bindings,
			`/owner/api/v1/memory/records?scope=${projectId}&deleted=5`,
			{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
		);
		expect(Object.keys((await response.json()) as object).sort()).toEqual([
			"complete",
			"epoch",
			"label",
			"records",
			"scope",
			"suppressed",
			"suspended",
		]);
	});

	it("gives an empty list for a scope without memories and has no promotion", async () => {
		const bindings = memoryEnv();
		const { view, text } = await openRecords(bindings, "general");
		expect(view?.records).toEqual([]);
		expect(text).not.toMatch(/promot/i);
		const refused = await postRecords(bindings, "preview", {
			scope: "general",
			epoch: view?.epoch,
			items: [],
		});
		expect(refused.code).toBe("invalid_selection");
	});
});
