import { env } from "cloudflare:test";
import { MemoryRecallResultSchema } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	issueVaultToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	bulkId,
	capture,
	enrollProject,
	openRecords,
	PROJECT_PATH,
	postRecords,
	type RecordForm,
	recordForm,
	seedRecords,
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

/** Open the list and select the records whose value starts with one of `ids`. */
async function select(
	bindings: Env,
	scope: string,
	ids: readonly string[],
): Promise<RecordForm> {
	const { html, cookie } = await openRecords(bindings, scope);
	const form = recordForm(html, cookie);
	return {
		...form,
		records: form.records.filter((record) =>
			ids.some((id) => record.startsWith(id)),
		),
	};
}

/** Select `ids`, open the preview and return the confirm form with its page. */
async function preview(
	bindings: Env,
	scope: string,
	ids: readonly string[],
): Promise<RecordForm & { html: string }> {
	const shown = await postRecords(
		bindings,
		"preview",
		await select(bindings, scope, ids),
	);
	expect(shown.response.status).toBe(200);
	return { ...recordForm(shown.html, shown.cookie), html: shown.html };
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
		expect(confirm.html).toContain(WRONG.learning);
		expect(confirm.html).not.toContain(RIGHT.learning);
		expect(confirm.html).toContain(`Delete 1 memory from ${PROJECT_PATH}`);
		for (const effect of [
			"Agents stop getting",
			"leave the vault",
			"about 30 days",
			"with other words",
		])
			expect(confirm.html).toContain(effect);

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
		const { response } = await postRecords(bindings, "delete", confirm);
		expect(response.status).toBe(303);
		const location = response.headers.get("location") ?? "";
		expect(location).toBe(
			`${ORIGIN}/owner/memory/records?scope=${projectId}&deleted=1`,
		);
		const list = await openRecords(bindings, projectId, "&deleted=1");
		expect(list.html).toContain("Deleted 1 memory.");
		expect(list.html).not.toContain(WRONG.condition);
		expect(list.html).toContain(RIGHT.condition);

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
		await postRecords(
			bindings,
			"delete",
			await preview(bindings, projectId, [wrong]),
		);
		const vault = (
			await issueVaultToken(bindings, await registerClient(bindings), ORIGIN)
		).access_token;
		const path = `Agents/Memory/_pilot/repos/${PROJECT_PATH}/${wrong}.md`;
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
			expect(refused.html).toContain("Select from 1 through 64 memories.");
			expect(refused.html).toContain("70 memories");
			const direct = await postRecords(
				bindings,
				"delete",
				await select(bindings, projectId, ids),
			);
			expect(direct.response.status).toBe(400);
		}
		expect(await facts(bindings)).toEqual(before);
		const confirm = await preview(bindings, projectId, all.slice(0, 64));
		expect(confirm.html).toContain(`Delete 64 memories from ${PROJECT_PATH}`);
		const done = await postRecords(bindings, "delete", confirm);
		expect([done.response.status, done.html]).toEqual([303, ""]);
		expect(done.response.headers.get("location")).toContain("&deleted=64");
		expect((await openRecords(bindings, projectId)).html).toContain(
			"6 memories",
		);
		const live = (await liveFiles(bindings)) as Record<string, number>;
		expect(live.counted).toBe(live.stored);
	});

	it("refuses a malformed or repeated selection", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const valid = `${wrong}.1`;
		const before = await facts(bindings);
		for (const records of [
			[valid, valid],
			[valid, "x"],
			[wrong],
			[`${wrong}.-1`],
			[`${wrong}.1.1`],
			[`${wrong.toUpperCase()}.1`],
		])
			for (const step of ["preview", "delete"] as const) {
				const form = await select(bindings, projectId, []);
				const { response, html } = await postRecords(bindings, step, {
					...form,
					records,
				});
				expect([records, response.status]).toEqual([records, 400]);
				expect(html).toContain("Select from 1 through 64 memories.");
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
			const { response, html } = await postRecords(bindings, "delete", confirm);
			expect(response.status).toBe(412);
			expect(html).toContain("changed or are already deleted");
			expect(html).toContain(RIGHT.condition);
			expect(await facts(bindings)).toEqual(before);
		}
	});

	it("refuses an old epoch, another scope, an unknown scope and a suspended project", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		/** Confirm with changed fields and return the status. */
		const confirmWith = async (fields: Record<string, string>) => {
			const confirm = await preview(bindings, projectId, [wrong]);
			const { response } = await postRecords(bindings, "delete", {
				...confirm,
				fields: { ...confirm.fields, ...fields },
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
		const refused = await postRecords(bindings, "delete", confirm);
		expect(refused.response.status).toBe(409);
		expect(refused.html).toContain("Resume the project to delete memories.");
		expect(refused.html).not.toContain("<form");
		expect(refused.html).toContain(WRONG.condition);
		expect(await facts(bindings)).toEqual(before);
	});

	it("checks revision, epoch and project state again in the Vault transaction", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong, right } = await project(bindings);
		const { fields, records } = await preview(bindings, projectId, [
			wrong,
			right,
		]);
		const items = records.map((record) => {
			const [id = "", revision] = record.split(".");
			return { memory_id: id, ledger_rev: Number(revision) };
		});
		const request = { scope: projectId, epoch: fields.epoch ?? "", items };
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
			const { response } = await postRecords(bindings, "delete", confirm);
			expect(response.status).toBe(503);
			expect(await facts(bindings)).toEqual(before);
		}
	});

	it("answers a repeated confirm with the current list", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const confirm = await preview(bindings, projectId, [wrong]);
		const both = await Promise.all([
			postRecords(bindings, "delete", confirm),
			postRecords(bindings, "delete", confirm),
		]);
		const again = await postRecords(bindings, "delete", confirm);
		expect(both.map((item) => item.response.status).sort()).toEqual([303, 412]);
		const repeated = both.find((item) => item.response.status === 412);
		for (const item of [repeated, again]) {
			expect(item?.response.status).toBe(412);
			expect(item?.html).toContain("changed or are already deleted");
			expect(item?.html).toContain(RIGHT.condition);
			expect(item?.html).not.toContain(WRONG.condition);
		}
		expect(
			await sql(bindings, "SELECT 1 FROM changes WHERE op = 'delete'"),
		).toHaveLength(1);
	});

	it("deletes nothing with a used form whose memories are still current", async () => {
		const bindings = memoryEnv();
		const { projectId, wrong } = await project(bindings);
		const used = await select(bindings, projectId, [wrong]);
		await postRecords(bindings, "preview", used);
		const before = await facts(bindings);
		for (const form of [used, { ...used, cookie: "" }]) {
			const { response, html } = await postRecords(bindings, "delete", form);
			expect(response.status).toBe(403);
			expect(html).toContain("already used or is too old");
			expect(html).toContain(WRONG.condition);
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
				const { response, html } = await postRecords(
					bindings,
					step,
					confirm,
					headers,
				);
				expect(response.status).toBe(status);
				expect(html).not.toContain(WRONG.condition);
			}
		expect(
			await vaultOf(bindings).deleteMemoryRecords("other-owner", {
				scope: projectId,
				epoch: confirm.fields.epoch ?? "",
				items: [{ memory_id: wrong, ledger_rev: 1 }],
			}),
		).toEqual({ ok: false, code: "not_found" });
		expect(await facts(bindings)).toEqual(before);
	});

	it("shows only a plain count from the address", async () => {
		const bindings = memoryEnv();
		const { projectId } = await project(bindings);
		for (const value of ["0", "65", "1e1", "%3Cb%3E", "-1"])
			expect(
				(await openRecords(bindings, projectId, `&deleted=${value}`)).html,
			).not.toContain("Deleted");
	});

	it("offers no form for a scope without memories", async () => {
		const bindings = memoryEnv();
		const { html } = await openRecords(bindings, "general");
		expect(html).not.toMatch(/promot/i);
		expect(html).not.toContain("<form");
	});
});
