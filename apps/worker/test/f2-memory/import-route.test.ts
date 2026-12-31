import { env, runInDurableObject } from "cloudflare:test";
import { MEMORY_FEATURES_HEADER } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	issueMemoryToken,
	issueVaultToken,
	mcp,
	memoryEnv,
	ORIGIN,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	capture,
	enrollProject,
	openRecords,
	postRecords,
	selectionOf,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import { expect, it } from "vitest";

/** Synthetic fact whose hint must not change its project fingerprint. */
const item = {
	schema_version: 1,
	kind: "incident",
	condition: "When zebra builds fail",
	learning: "Use zebra tests.",
	origin: "claude-code",
	scope_hint: "general",
};
/** Send raw or JSON data with the selected credential. */
function post(b: Env, token: string, body: unknown, route = "import") {
	return call(b, `/memory/v1/${route}`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}
/** Isolated adapter, recall credential and current request envelope. */
async function fixture() {
	const b = memoryEnv(env);
	const { token, projectId } = await enrollProject(b);
	const recall = await issueMemoryToken(b, await registerClient(b), {
		scope: "memory:recall",
		remote: "git@github.com:org/repo.git",
		project: projectId,
	});
	const body = { item, epoch: await epochOf(b), session: SESSION };
	return { b, token, projectId, body, recall: recall.access_token };
}
/** Ask for the grant's project count without a body or project selector. */
function getCount(b: Env, token: string) {
	return call(b, "/memory/v1/import", {
		headers: { authorization: `Bearer ${token}` },
	});
}
it.each(["empty", "two", "expired", "other project"])(
	"counts only live project imports: %s",
	async (mode) => {
		const { b, token, body } = await fixture();
		if (mode !== "empty") {
			expect((await post(b, token, body)).status).toBe(200);
			expect(
				(
					await post(b, token, {
						...body,
						item: { ...item, learning: "Use another test." },
					})
				).status,
			).toBe(200);
		}
		if (mode === "expired")
			await sql(
				b,
				"UPDATE memory_import_items SET expires_at = 0 WHERE learning = 'Use zebra tests.'",
			);
		if (mode === "other project")
			await sql(
				b,
				"UPDATE memory_import_items SET project_id = 'other' WHERE learning = 'Use zebra tests.'",
			);
		const before = await sql(
			b,
			"SELECT * FROM memory_import_items ORDER BY item_id",
		);
		const response = await getCount(b, token);
		expect(response.status).toBe(200);
		expect(response.headers.get(MEMORY_FEATURES_HEADER)).toBe(
			"work-recall,import-staging,import-count",
		);
		expect(await response.json()).toEqual({
			staged: mode === "empty" ? 0 : mode === "two" ? 2 : 1,
		});
		expect(
			await sql(b, "SELECT * FROM memory_import_items ORDER BY item_id"),
		).toEqual(before);
	},
);
it("needs a credential for the count", async () => {
	expect((await call(memoryEnv(env), "/memory/v1/import")).status).toBe(401);
});
it("refuses recall-only grants for both import methods", async () => {
	const { b, recall, body } = await fixture();
	await denied(await post(b, recall, body), 403, "forbidden_scope");
	await denied(await getCount(b, recall), 403, "forbidden_scope");
});
/** Check the fixed refusal without any submitted text. */
async function denied(response: Response, status: number, error: string) {
	expect(response.status).toBe(status);
	const body = await response.json();
	expect(body).toMatchObject({ error });
	expect(JSON.stringify(body)).not.toContain("zebra");
}
it("replays one row without a file, projection, receipt, session charge or recall result", async () => {
	const { b, token, body, recall } = await fixture();
	const staged = await post(b, token, body);
	expect(staged.status).toBe(200);
	const first = await staged.json();
	expect(first).toMatchObject({
		result: "staged",
		item_id: expect.any(String),
		expires_at: expect.any(Number),
	});
	expect(await (await post(b, token, body)).json()).toEqual(first);
	expect(await sql(b, "SELECT * FROM memory_import_items")).toHaveLength(1);
	for (const table of [
		"files",
		"memory_registry",
		"memory_ledger",
		"memory_vector_state",
		"memory_receipts",
		"memory_capture_sessions",
	])
		expect(await sql(b, `SELECT * FROM ${table}`)).toEqual([]);
	const read = await post(
		b,
		token,
		{ session: SESSION, turn: 1, query: "zebra" },
		"recall",
	);
	for (const reply of [staged, read])
		expect(reply.headers.get(MEMORY_FEATURES_HEADER)).toBe(
			"work-recall,import-staging,import-count",
		);
	expect(await read.json()).toMatchObject({ snippets: [] });
	const tool = await mcp(b, "/memory/mcp", recall, "tools/call", {
		name: "memory_recall",
		arguments: { query: "zebra" },
	});
	expect(await tool.json()).toMatchObject({
		result: { structuredContent: { snippets: [] } },
	});
});
it("checks credentials before malformed JSON and respects capture controls", async () => {
	const { b, token, body, recall, projectId } = await fixture();
	await denied(await post(b, recall, "{"), 403, "forbidden_scope");
	const vault = await issueVaultToken(b, await registerClient(b), ORIGIN);
	expect((await post(b, vault.access_token, "{")).status).toBe(401);
	const importer = await issueMemoryToken(b, await registerClient(b), {
		scope: "memory:import",
	});
	await denied(
		await post(b, importer.access_token, "{"),
		403,
		"forbidden_scope",
	);
	expect((await post(b, token, body)).status).toBe(200);
	await sql(
		b,
		"INSERT INTO memory_grant_controls SELECT grant_id,0,1,1 FROM memory_grants",
	);
	await denied(await post(b, token, body), 403, "grant_disabled");
	await denied(await getCount(b, token), 403, "grant_disabled");
	await sql(
		b,
		"INSERT INTO revoked_grants SELECT grant_id,1 FROM memory_grants",
	);
	await denied(await post(b, token, "{"), 401, "revoked");
	await denied(await getCount(b, token), 401, "revoked");
	const deletion = await vaultOf(b).applyMemoryOwnerAction("synthetic-owner", {
		action: "delete_project",
		project_id: projectId,
		expected_owner_revision:
			(await vaultOf(b).readMemoryOwnerState("synthetic-owner"))
				?.owner_revision ?? 0,
	});
	expect(deletion.ok).toBe(true);
	expect(await sql(b, "SELECT * FROM memory_import_items")).toEqual([]);
});
it("rejects bad envelopes, invalid or unsafe items, stale epochs and disabled memory", async () => {
	const { b, token, body } = await fixture();
	for (const bad of [
		"{",
		{ ...body, key: "key" },
		{ session: SESSION, epoch: body.epoch },
		JSON.stringify(body) + " ".repeat(8192),
	])
		await denied(await post(b, token, bad), 400, "invalid_request");
	for (const fields of [
		{ origin: "A/B" },
		{ source: "abc" },
		{ condition: "x".repeat(1024) },
		{ learning: `ghp_${"a".repeat(36)}` },
	])
		await denied(
			await post(b, token, { ...body, item: { ...item, ...fields } }),
			422,
			"invalid_candidate",
		);
	await denied(
		await post(b, token, { ...body, epoch: "a".repeat(32) }),
		409,
		"epoch_mismatch",
	);
	expect((await post(memoryEnv(env, false), token, body)).status).toBe(404);
	expect(await sql(b, "SELECT * FROM memory_import_items")).toEqual([]);
});
it("checks the ledger before staging even with a general hint", async () => {
	const { b, token, projectId, body } = await fixture();
	await capture(b, token, {
		condition: item.condition,
		learning: item.learning,
	});
	expect(await (await post(b, token, body)).json()).toEqual({
		result: "duplicate",
	});
	const page = await openRecords(b, projectId);
	if (!page.view) throw new Error("The record list did not load");
	const deleted = await postRecords(b, "delete", selectionOf(page.view));
	expect(deleted.view).toEqual({ deleted: 1 });
	expect(await (await post(b, token, body)).json()).toEqual({
		result: "retired",
	});
	expect(await sql(b, "SELECT * FROM memory_import_items")).toEqual([]);
});
it("limits new rows per grant and project and frees expired slots at 24 hours", async () => {
	const { b, token, body } = await fixture();
	const start = Date.now();
	/** Advance only the staging clock, not OAuth token time. */
	async function advance(ms: number) {
		await runInDurableObject(vaultOf(b), (instance) => {
			const store = Reflect.get(instance, "memoryImportStore") as object;
			Reflect.set(
				Reflect.get(store, "ports") as object,
				"now",
				() => start + ms,
			);
		});
	}
	/** Each index gives a distinct fingerprint. */
	const stage = (n: number) =>
		post(b, token, {
			...body,
			item: { ...item, learning: `Test number ${n}` },
		});
	await advance(0);
	for (let n = 0; n < 32; n++) expect((await stage(n)).status).toBe(200);
	const limited = await stage(32);
	expect(limited.status).toBe(429);
	expect(await limited.json()).toMatchObject({
		error: "capped",
		retry_after: 60,
	});
	await advance(60_000);
	for (let n = 32; n < 64; n++) expect((await stage(n)).status).toBe(200);
	await advance(120_000);
	expect((await stage(0)).status).toBe(200);
	await denied(await stage(64), 429, "capped");
	const second = await issueMemoryToken(b, await registerClient(b), {
		scope: "memory:recall memory:capture",
		remote: "git@github.com:org/second.git",
		project: "new",
	});
	expect((await post(b, second.access_token, body)).status).toBe(200);
	await advance(86_400_000);
	expect((await stage(64)).status).toBe(200);
	expect(await sql(b, "SELECT * FROM memory_import_items")).toHaveLength(34);
});
