import { env } from "cloudflare:test";
import {
	OwnerApiClientGrantsSchema,
	OwnerApiErrorSchema,
	OwnerApiMemoryImportSchema,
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
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	capture,
	enrollProject,
	seedRecords,
	sql,
} from "@worker/test-fixtures/f2-memory-records";
import {
	type ApiSession,
	apiGet,
	openApiSession,
} from "@worker/test-fixtures/owner-api";
import { describe, expect, it } from "vitest";

/** Send one change with the exact JSON text `text`, after a new CSRF state. */
async function sendText(
	session: ApiSession,
	path: string,
	text: string,
): Promise<Response> {
	const csrf = await session.csrf();
	return call(session.bindings, `/owner/api/v1${path}`, {
		method: "POST",
		headers: {
			"Cf-Access-Jwt-Assertion": session.assertion,
			Origin: ORIGIN,
			Cookie: session.cookie,
			"x-vaultwire-csrf": csrf,
			"content-type": "application/json",
		},
		body: text,
	});
}

/** Status and code of a refusal. */
async function refusal(response: Response): Promise<[number, string]> {
	return [
		response.status,
		OwnerApiErrorSchema.parse(await response.json()).code,
	];
}

/** Register one synthetic client with `count` grants and return its client ID. */
async function seedGrants(bindings: Env, count: number): Promise<string> {
	const clientId = `client-${crypto.randomUUID()}`;
	const stub = vaultOf(bindings);
	for (let index = 0; index < count; index += 1) {
		const consent = await stub.beginClientConsent(
			"synthetic-owner",
			clientId,
			"Synthetic client",
			"agent",
		);
		expect(
			await stub.registerClientGrant({
				owner_subject: "synthetic-owner",
				client_id: clientId,
				grant_id: `grant-${String(index).padStart(3, "0")}`,
				generation: consent.generation,
				consent_id: consent.consent_id,
			}),
		).toBe(true);
	}
	return clientId;
}

describe("owner console API change bodies", () => {
	it("refuses a body that names one member two times, at each depth", async () => {
		const bindings = memoryEnv(env);
		const clientId = await seedGrants(bindings, 1);
		const { projectId } = await enrollProject(bindings);
		const session = await openApiSession(bindings);
		const revision = OwnerApiMemorySchema.parse(
			await (await apiGet(session, "/memory")).json(),
		).state.owner_revision;
		const action = `"action":"set_project_state","project_id":"${projectId}","expected_owner_revision":${revision}`;
		for (const [path, text] of [
			[`/clients/${clientId}/rename`, '{"name":"First","name":"Second"}'],
			// An escape names the same member as its plain form.
			[`/clients/${clientId}/rename`, '{"name":"First","\\u006eame":"Second"}'],
			[
				"/memory/actions",
				`{"action":{${action},"state":"active","state":"suspended"}}`,
			],
			[
				"/memory/actions",
				`{"action":{${action},"state":"suspended"},"confirm_zero":false,"confirm_zero":true}`,
			],
			[
				"/memory/actions",
				`{"action":{${action},"state":"active"},"action":{${action},"state":"suspended"}}`,
			],
		] as const)
			expect([
				text,
				...(await refusal(await sendText(session, path, text))),
			]).toEqual([text, 400, "invalid_form"]);
		// Nothing changed: the name and the project state are the first ones.
		const listed = (await (
			await apiGet(session, `/clients/${clientId}/grants`)
		).json()) as { client: { name: string } };
		expect(listed.client.name).toBe("Synthetic client");
		const memory = OwnerApiMemorySchema.parse(
			await (await apiGet(session, "/memory")).json(),
		);
		expect(memory.state.owner_revision).toBe(revision);
		expect(memory.state.projects[0]?.state).toBe("active");
		// The same member name in two different objects is not a duplicate.
		const nested = await sendText(
			session,
			"/memory/actions",
			`{"action":{"action":"set_semantic_budget","budget":{"daily_recalls":1,"monthly_recalls":2},"expected_owner_revision":${revision}}}`,
		);
		expect(nested.status).toBe(200);
		// A member value that holds the text of a duplicate is data, not a duplicate.
		const text = await sendText(
			session,
			`/clients/${clientId}/rename`,
			JSON.stringify({ name: '{"name":"a","name":"b"}' }),
		);
		expect(text.status).toBe(200);
	});

	it("accepts only an empty object for a change without parameters", async () => {
		const bindings = memoryEnv(env);
		const clientId = await seedGrants(bindings, 1);
		const session = await openApiSession(bindings);
		for (const path of [
			`/clients/${clientId}/revoke`,
			`/clients/${clientId}/remove`,
			"/exports",
			"/blob-gc",
		])
			for (const text of [
				'{"if_generation":1}',
				'{"confirm":false}',
				'{"":null}',
			])
				expect([
					path,
					...(await refusal(await sendText(session, path, text))),
				]).toEqual([path, 400, "invalid_form"]);
		// No refused request revoked the client.
		const grants = OwnerApiClientGrantsSchema.parse(
			await (await apiGet(session, `/clients/${clientId}/grants`)).json(),
		);
		expect(grants.grants.map((grant) => grant.revoked)).toEqual([false]);
		expect(
			(await sendText(session, `/clients/${clientId}/revoke`, " {\n} ")).status,
		).toBe(200);
	});

	it("refuses a budget without both values", async () => {
		const bindings = memoryEnv(env);
		const session = await openApiSession(bindings);
		for (const budget of [
			"{}",
			'{"daily_recalls":5}',
			'{"monthly_recalls":5}',
			'{"daily_recalls":null,"monthly_recalls":5}',
		]) {
			const response = await sendText(
				session,
				"/memory/actions",
				`{"action":{"action":"set_semantic_budget","budget":${budget},"expected_owner_revision":0},"confirm_zero":true}`,
			);
			expect([budget, ...(await refusal(response))]).toEqual([
				budget,
				400,
				"invalid_budget",
			]);
		}
		const absent = await sendText(
			session,
			"/memory/actions",
			'{"action":{"action":"set_semantic_budget","expected_owner_revision":0},"confirm_zero":true}',
		);
		expect(await refusal(absent)).toEqual([400, "invalid_budget"]);
		const memory = OwnerApiMemorySchema.parse(
			await (await apiGet(session, "/memory")).json(),
		);
		expect(memory.state.owner_revision).toBe(0);
		expect(memory.budget_source).toBe("default");
	});

	it("keeps the 16 KiB limit of a record body", async () => {
		const bindings = memoryEnv(env);
		const { projectId } = await enrollProject(bindings);
		await seedRecords(bindings, projectId, 64);
		const session = await openApiSession(bindings);
		const view = OwnerApiMemoryRecordsSchema.parse(
			await (
				await apiGet(session, `/memory/records?scope=${projectId}`)
			).json(),
		);
		const body = JSON.stringify({
			scope: view.scope,
			epoch: view.epoch,
			items: view.records.map((record) => ({
				memory_id: record.memory_id,
				ledger_rev: record.ledger_rev,
			})),
		});
		// A full selection is larger than the limit of an ordinary change.
		expect(body.length).toBeGreaterThan(4_096);
		/** The same JSON value with spaces after it, `size` bytes in all. */
		const padded = (size: number) => body + " ".repeat(size - body.length);
		const within = await sendText(
			session,
			"/memory/records/preview",
			padded(16_384),
		);
		expect(within.status).toBe(200);
		const past = await sendText(
			session,
			"/memory/records/preview",
			padded(16_385),
		);
		expect(await refusal(past)).toEqual([400, "invalid_form"]);
	});
});

describe("owner console API pages and text answers", () => {
	it("gives the second grant page for the cursor of the first", async () => {
		const bindings = memoryEnv(env);
		const clientId = await seedGrants(bindings, 34);
		const session = await openApiSession(bindings);
		const first = OwnerApiClientGrantsSchema.parse(
			await (await apiGet(session, `/clients/${clientId}/grants`)).json(),
		);
		expect(first.grants).toHaveLength(32);
		expect(first.grants[0]?.grant_id).toBe("grant-000");
		expect(first.next_cursor).not.toBeNull();
		const second = OwnerApiClientGrantsSchema.parse(
			await (
				await apiGet(
					session,
					`/clients/${clientId}/grants?cursor=${encodeURIComponent(first.next_cursor ?? "")}`,
				)
			).json(),
		);
		expect(second.grants.map((grant) => grant.grant_id)).toEqual([
			"grant-032",
			"grant-033",
		]);
		expect(second.next_cursor).toBeNull();
		expect(second.client?.client_id).toBe(clientId);
	});

	it("refuses a cursor that is not a page cursor, and an unknown query name", async () => {
		const bindings = memoryEnv(env);
		const clientId = await seedGrants(bindings, 1);
		const session = await openApiSession(bindings);
		for (const path of [
			"/clients?cursor=next",
			"/clients?cursor=v1:-1",
			`/clients/${clientId}/grants?cursor=${"9".repeat(40)}`,
			"/clients?page=2",
		])
			expect([path, ...(await refusal(await apiGet(session, path)))]).toEqual([
				path,
				400,
				"invalid_form",
			]);
	});

	it("gives the expiry of a staged item in Unix milliseconds, in the list and in the preview", async () => {
		const bindings = memoryEnv(env);
		const { token, projectId } = await enrollProject(bindings);
		const staged = await call(bindings, "/memory/v1/import", {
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
					learning: "Run zebra first.",
					origin: "claude-code",
					scope_hint: "project",
				},
			}),
		});
		expect(staged.status).toBe(200);
		const [row] = await sql(
			bindings,
			"SELECT item_id, expires_at FROM memory_import_items",
		);
		const expiry = Number(row?.expires_at);
		// A time in seconds is near 1.8e9. A time in milliseconds is near 1.8e12.
		expect(expiry).toBeGreaterThan(Date.now());
		const session = await openApiSession(bindings);
		const list = OwnerApiMemoryImportSchema.parse(
			await (
				await apiGet(session, `/memory/import?project=${projectId}`)
			).json(),
		);
		expect(list.items.map((item) => item.expires_at)).toEqual([expiry]);
		const preview = await sendText(
			session,
			"/memory/import/preview",
			JSON.stringify({
				project: projectId,
				epoch: list.epoch,
				items: [{ id: row?.item_id, destination: "project" }],
			}),
		);
		expect(
			OwnerApiMemoryImportSchema.parse(await preview.json()).items.map(
				(item) => item.expires_at,
			),
		).toEqual([expiry]);
	});

	it("forbids a transform of each answer that carries memory text", async () => {
		const bindings = memoryEnv(env);
		const { token, projectId } = await enrollProject(bindings);
		await capture(bindings, token, {
			kind: "incident",
			condition: "When zebra builds fail",
			learning: "Write to owner@example.test first.",
		});
		const session = await openApiSession(bindings);
		const records = await apiGet(session, `/memory/records?scope=${projectId}`);
		const view = OwnerApiMemoryRecordsSchema.parse(
			await records.clone().json(),
		);
		const preview = await sendText(
			session,
			"/memory/records/preview",
			JSON.stringify({
				scope: view.scope,
				epoch: view.epoch,
				items: view.records.map((record) => ({
					memory_id: record.memory_id,
					ledger_rev: record.ledger_rev,
				})),
			}),
		);
		expect(await preview.clone().text()).toContain("owner@example.test");
		for (const response of [
			records,
			preview,
			await apiGet(session, "/memory"),
			await apiGet(session, `/memory/import?project=${projectId}`),
		]) {
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe(
				"no-store, no-transform",
			);
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		}
	});
});
