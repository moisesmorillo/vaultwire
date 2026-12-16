import { env } from "cloudflare:test";
import type { MemoryRecordsView } from "@worker/application/memory-owner";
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
import {
	renderMemoryDeletionPreview,
	renderMemoryRecordsPage,
} from "@worker/transport/owner-pages/memory-records";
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

describe("owner memory records page", () => {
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
		const { response, html } = await openRecords(bindings, projectId);
		expect(response.status).toBe(200);
		expect(html).toContain("github.com/org/repo");
		expect(html).toContain("2 memories");
		for (const text of [
			...Object.values(FIRST),
			...Object.values(SECOND),
			"Work laptop",
			"2026-01-02 03:04 UTC",
		])
			expect(html).toContain(text);
		expect(html.indexOf(SECOND.condition)).toBeLessThan(
			html.indexOf(FIRST.condition),
		);
		expect(html).not.toContain("not complete");

		await sql(
			bindings,
			"DELETE FROM client_generations WHERE client_id = ?",
			clientId,
		);
		expect((await openRecords(bindings, projectId)).html).toContain(clientId);

		const general = await openRecords(bindings, "general");
		expect(general.response.status).toBe(200);
		expect(general.html).toContain("No memories.");
		expect(general.html).not.toContain(FIRST.condition);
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
			expect((await openRecords(bindings, projectId)).html).not.toContain(
				FIRST.condition,
			);
			await sql(bindings, undo);
			expect((await openRecords(bindings, projectId)).html).toContain(
				FIRST.condition,
			);
		}
	});

	it("says when the list is not complete and how many records recall skips", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		await sql(bindings, "UPDATE memory_ledger SET state = 'suppressed'");
		expect((await openRecords(bindings, projectId)).html).toContain(
			"Recall skips 1 more record",
		);
		await sql(bindings, "DELETE FROM meta WHERE key LIKE 'memory_projection%'");
		expect((await openRecords(bindings, projectId)).html).toContain(
			"The list is not complete",
		);
	});

	it("shows hostile record text as plain text only", () => {
		const hostile = `<script>alert(1)</script>"><img src=x onerror=alert(1)> [link](https://evil.test) ‮txt`;
		const view: MemoryRecordsView = {
			scope: "general",
			label: `label ${hostile}`,
			suspended: false,
			epoch: "epoch",
			complete: true,
			suppressed: 0,
			records: [
				{
					memoryId: "01890000-0000-7000-8000-000000000001",
					ledgerRev: 1,
					kind: `kind ${hostile}`,
					condition: `condition ${hostile}`,
					learning: `learning ${hostile}`,
					learnedAt: 1,
					writer: `writer ${hostile}`,
				},
			],
		};
		const plainView: MemoryRecordsView = {
			...view,
			label: "l",
			records: view.records.map((record) => ({
				...record,
				kind: "k",
				condition: "c",
				learning: "l",
				writer: "w",
			})),
		};
		/** Names of all tags in order. Stored text must add none. */
		const tags = (page: string) => page.match(/<\/?[a-z][a-z0-9]*/gi);
		for (const render of [
			renderMemoryRecordsPage,
			renderMemoryDeletionPreview,
		]) {
			const html = render({ csrf: "csrf", view });
			const plain = render({ csrf: "csrf", view: plainView });
			expect(tags(html)).toEqual(tags(plain));
			expect(html.split("href=").length).toBe(plain.split("href=").length);
			expect(html).not.toContain("<script");
			for (const field of ["condition", "learning", "writer", "kind"])
				expect(html).toMatch(
					new RegExp(`<bdi[^>]*>${field} &lt;script&gt;[^<]*</bdi>`),
				);
		}
	});

	it("sends a policy that stops scripts and keeps the page out of every cache", async () => {
		const bindings = memoryEnv();
		const { headers } = (await openRecords(bindings, "general")).response;
		const policy = headers.get("content-security-policy") ?? "";
		for (const rule of [
			"default-src 'none'",
			"script-src 'none'",
			"object-src 'none'",
			"base-uri 'none'",
			"frame-ancestors 'none'",
			"form-action 'self'",
		])
			expect(policy).toContain(rule);
		// `no-transform` stops an edge feature that rewrites e-mail addresses with a script.
		expect(headers.get("cache-control")).toBe("no-store, no-transform");
		expect(headers.get("x-content-type-options")).toBe("nosniff");
	});

	it("answers only the owner, for a known scope, while memory is on", async () => {
		const bindings = memoryEnv();
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, FIRST);
		const path = `/owner/memory/records?scope=${projectId}`;
		const anonymous = await call(bindings, path);
		expect(anonymous.status).toBe(401);
		expect(await anonymous.text()).not.toContain(FIRST.condition);
		expect(
			await vaultOf(bindings).readMemoryRecords("other-owner", projectId),
		).toBeNull();
		for (const scope of ["0".repeat(32), "", "General", "x' OR 1=1"])
			expect((await openRecords(bindings, scope)).response.status).toBe(404);
		const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
		expect(
			(await call(bindings, "/owner/memory/records", { headers })).status,
		).toBe(404);
		expect((await call(memoryEnv(false), path, { headers })).status).toBe(404);
		expect(
			(await call(bindings, path, { headers }, "https://other.test")).status,
		).toBe(404);
	});

	it("shows all records of a full project on one page", async () => {
		const bindings = memoryEnv();
		const { projectId } = await enrollProject(bindings);
		await seedRecords(bindings, projectId, 128);
		const { html } = await openRecords(bindings, projectId);
		expect(html).toContain("128 memories");
		expect(html.split("Bulk learning.").length - 1).toBe(128);
		expect(html.indexOf("Bulk condition 128")).toBeLessThan(
			html.indexOf("Bulk condition 127"),
		);
	});

	it("is linked from the memory page for each project and for general", async () => {
		const bindings = memoryEnv();
		const { projectId } = await enrollProject(bindings);
		const response = await call(bindings, "/owner/memory", {
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		});
		const html = await response.text();
		for (const scope of [projectId, "general"])
			expect(html).toContain(`href="/owner/memory/records?scope=${scope}"`);
	});
});
