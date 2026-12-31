import { env } from "cloudflare:test";
import type { Env } from "@worker/env";
import {
	call,
	memoryEnv as memoryEnvOf,
	ownerAssertion,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	capture,
	enrollProject,
	openRecords,
	seedRecords,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Isolated memory environment of this suite, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Two synthetic memories of one project. */
const FIRST = {
	kind: "incident",
	condition: "When the parser test fails",
	learning: "Run the schema generator first.",
};
/** The newer one of the two. */
const SECOND = {
	kind: "decision",
	condition: "When a new table is added",
	learning: "Write the migration by hand.",
};

describe("owner memory records", () => {
	it("lists the current records of one scope, newest first, with their writer", async () => {
		const bindings = memoryEnv();
		const { token, clientId, projectId } = await enrollProject(bindings);
		const first = await capture(bindings, token, FIRST);
		const second = await capture(bindings, token, SECOND);
		await sql(
			bindings,
			"UPDATE memory_ledger SET created_at = ? WHERE memory_id = ?",
			Date.UTC(2026, 0, 2, 3, 4),
			first.memory_id,
		);
		await sql(
			bindings,
			"UPDATE memory_ledger SET created_at = ? WHERE memory_id = ?",
			Date.UTC(2026, 0, 3),
			second.memory_id,
		);
		await sql(
			bindings,
			"UPDATE client_generations SET name = 'Work laptop' WHERE client_id = ?",
			clientId,
		);
		const { response, view } = await openRecords(bindings, projectId);
		expect(response.status).toBe(200);
		expect(view).toMatchObject({
			scope: projectId,
			label: "github.com/org/repo",
			suspended: false,
			complete: true,
			suppressed: 0,
		});
		// Newest first, each with its text, its time and the name of its writer.
		expect(view?.records).toEqual([
			{
				memory_id: second.memory_id,
				ledger_rev: expect.any(Number),
				...SECOND,
				learned_at: Date.UTC(2026, 0, 3),
				writer: "Work laptop",
			},
			{
				memory_id: first.memory_id,
				ledger_rev: expect.any(Number),
				...FIRST,
				learned_at: Date.UTC(2026, 0, 2, 3, 4),
				writer: "Work laptop",
			},
		]);

		await sql(
			bindings,
			"DELETE FROM client_generations WHERE client_id = ?",
			clientId,
		);
		// A writer without a registration shows as its client ID.
		expect(
			(await openRecords(bindings, projectId)).view?.records.map(
				(record) => record.writer,
			),
		).toEqual([clientId, clientId]);

		const general = await openRecords(bindings, "general");
		expect(general.response.status).toBe(200);
		expect(general.view).toMatchObject({ scope: "general", records: [] });
		expect(general.text).not.toContain(FIRST.condition);
	});

	it("leaves out a record that is not current, of another epoch, or behind its file", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		for (const [change, undo] of [
			[
				"UPDATE memory_ledger SET state = 'retired'",
				"UPDATE memory_ledger SET state = 'current'",
			],
			[
				"UPDATE memory_registry SET epoch = epoch || 'x'",
				"UPDATE memory_registry SET epoch = (SELECT value FROM meta WHERE key = 'epoch')",
			],
			[
				"UPDATE files SET rev = rev + 1 WHERE path LIKE 'Agents/Memory/%'",
				"UPDATE files SET rev = rev - 1 WHERE path LIKE 'Agents/Memory/%'",
			],
			[
				"UPDATE files SET deleted = 1 WHERE path LIKE 'Agents/Memory/%'",
				"UPDATE files SET deleted = 0 WHERE path LIKE 'Agents/Memory/%'",
			],
		] as const) {
			await sql(bindings, change);
			expect((await openRecords(bindings, projectId)).text).not.toContain(
				FIRST.condition,
			);
			await sql(bindings, undo);
			expect((await openRecords(bindings, projectId)).text).toContain(
				FIRST.condition,
			);
		}
	});

	it("says when the list is not complete and how many records recall skips", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		await sql(bindings, "UPDATE memory_ledger SET state = 'suppressed'");
		expect((await openRecords(bindings, projectId)).view).toMatchObject({
			suppressed: 1,
			complete: true,
			records: [],
		});
		await sql(bindings, "DELETE FROM meta WHERE key LIKE 'memory_projection%'");
		expect((await openRecords(bindings, projectId)).view?.complete).toBe(false);
	});

	it("gives hostile record text as JSON data that no browser runs", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		const hostile = `<script>alert(1)</script>"><img src=x onerror=alert(1)> [link](https://evil.test)`;
		await capture(bindings, token, {
			kind: "incident",
			condition: `condition ${hostile}`,
			learning: `learning ${hostile}`,
		});
		const { response, view } = await openRecords(bindings, projectId);
		// The text is exact data. The console writes it as a text node inside `bdi`.
		expect(view?.records[0]).toMatchObject({
			condition: `condition ${hostile}`,
			learning: `learning ${hostile}`,
		});
		expect(response.headers.get("content-type")).toBe(
			"application/json; charset=utf-8",
		);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	});

	it("keeps the record list out of every cache, and the page holds no record", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		const { headers } = (await openRecords(bindings, projectId)).response;
		expect(headers.get("cache-control")).toBe("no-store, no-transform");
		expect(headers.get("x-content-type-options")).toBe("nosniff");
		const page = await call(
			bindings,
			`/owner/memory/records?scope=${projectId}`,
			{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
		);
		const policy = page.headers.get("content-security-policy") ?? "";
		for (const rule of [
			"default-src 'none'",
			"script-src 'self'",
			"base-uri 'none'",
			"frame-ancestors 'none'",
			"form-action 'none'",
		])
			expect(policy).toContain(rule);
		expect(page.headers.get("cache-control")).toBe("no-store, no-transform");
		// The document is the same for every scope: record text never enters it.
		expect(await page.text()).not.toContain(FIRST.condition);
	});

	it("answers only the owner, for a known scope, while memory is on", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		for (const path of [
			`/owner/api/v1/memory/records?scope=${projectId}`,
			`/owner/memory/records?scope=${projectId}`,
		]) {
			const anonymous = await call(bindings, path);
			expect(anonymous.status).toBe(401);
			expect(await anonymous.text()).not.toContain(FIRST.condition);
			const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
			expect((await call(memoryEnv(false), path, { headers })).status).toBe(
				404,
			);
			expect(
				(await call(bindings, path, { headers }, "https://other.test")).status,
			).toBe(404);
		}
		expect(
			await vaultOf(bindings).readMemoryRecords("other-owner", projectId),
		).toBeNull();
		for (const scope of ["0".repeat(32), "", "General", "x' OR 1=1"])
			expect((await openRecords(bindings, scope)).response.status).toBe(404);
		expect(
			(
				await call(bindings, "/owner/api/v1/memory/records", {
					headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
				})
			).status,
		).toBe(404);
	});

	it("gives all records of a full project in one answer", async () => {
		const bindings = memoryEnv();
		const { projectId } = await enrollProject(bindings);
		await seedRecords(bindings, projectId, 128);
		const { view } = await openRecords(bindings, projectId);
		expect(view?.records).toHaveLength(128);
		expect(view?.records.every((r) => r.learning === "Bulk learning.")).toBe(
			true,
		);
		expect(view?.records.slice(0, 2).map((r) => r.condition)).toEqual([
			"Bulk condition 128",
			"Bulk condition 127",
		]);
	});

	it("names each project in the memory state, which the console links to its records", async () => {
		const bindings = memoryEnv();
		const { projectId } = await enrollProject(bindings);
		const response = await call(bindings, "/owner/api/v1/memory", {
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		});
		const view = (await response.json()) as {
			state: { projects: { project_id: string }[] };
		};
		expect(view.state.projects.map((project) => project.project_id)).toEqual([
			projectId,
		]);
		for (const scope of [projectId, "general"])
			expect((await openRecords(bindings, scope)).response.status).toBe(200);
	});
});
