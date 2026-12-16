/**
 * Synthetic memory records of the owner record page tests: an enrolled project, real captures and
 * bulk rows.
 * @packageDocumentation
 */
import { runInDurableObject } from "cloudflare:test";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	issueMemoryToken,
	ORIGIN,
	ownerAssertion,
	projectIdOf,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { expect } from "vitest";

/** Display folder of the enrolled synthetic project. */
export const PROJECT_PATH = "github.com/org/repo";

/** Run SQL in the test Vault. */
export async function sql(
	bindings: Env,
	statement: string,
	...values: SqlStorageValue[]
) {
	return runInDurableObject(vaultOf(bindings), (_instance, durable) =>
		durable.storage.sql.exec(statement, ...values).toArray(),
	);
}

/** A new UUIDv7 for a capture key. */
function newKey(): string {
	const hex = Date.now().toString(16).padStart(12, "0");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-${crypto.randomUUID().slice(-12)}`;
}

/** Text of one synthetic memory. */
export interface RecordText {
	/** Record kind. */
	kind?: string;
	/** Condition of the fact. */
	condition: string;
	/** Learned conclusion. */
	learning: string;
}

/** Send one capture of `text` and return the parsed reply. It expects status 200. */
export async function capture(
	bindings: Env,
	token: string,
	text: RecordText,
): Promise<{ result: string; memory_id: string }> {
	const response = await call(bindings, "/memory/v1/capture", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({
			session: SESSION,
			epoch: await epochOf(bindings),
			key: newKey(),
			turn: "turn-0001",
			intent: "create",
			candidate: {
				schema_version: 1,
				kind: "incident",
				...text,
				evidence: [{ type: "user_statement", observation: "It is synthetic." }],
				source: "src/example.ts",
			},
			attestation: [{ type: "user_statement", observed_turn: "turn-0001" }],
			recalled_ids: [],
		}),
	});
	expect(response.status).toBe(200);
	return response.json();
}

/** Enroll one adapter on a new project. Returns its token, its client ID and the project ID. */
export async function enrollProject(bindings: Env) {
	const clientId = await registerClient(bindings);
	const { access_token: token } = await issueMemoryToken(bindings, clientId, {
		scope: "memory:recall memory:capture",
		remote: `git@github.com:org/repo.git`,
		project: "new",
	});
	return {
		token,
		clientId,
		projectId: await projectIdOf(bindings, PROJECT_PATH),
	};
}

/** The memory ID of bulk record `index`. */
export function bulkId(index: number): string {
	return `01890000-0000-7000-8000-${String(index).padStart(12, "0")}`;
}

/** Insert `count` current records with their live files, without captures. The text is synthetic. */
export async function seedRecords(
	bindings: Env,
	scope: string,
	count: number,
): Promise<void> {
	const epoch = String(await epochOf(bindings));
	await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
		const { sql: store } = durable.storage;
		durable.storage.transactionSync(() => {
			for (let index = 1; index <= count; index += 1) {
				const id = bulkId(index);
				const path = `Agents/Memory/_pilot/repos/${PROJECT_PATH}/${id}.md`;
				store.exec(
					"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, deleted, updated_at, origin) VALUES (?, ?, 1, 1, ?, 1, 'text', 'x', 0, 1, 'bulk-client')",
					path,
					path.toLowerCase(),
					"0".repeat(64),
				);
				store.exec(
					"INSERT INTO memory_ledger (scope, memory_id, path, head_rev, state, supersedes, fingerprint, ledger_rev, created_at, updated_at) VALUES (?, ?, ?, 1, 'current', NULL, ?, 1, ?, ?)",
					scope,
					id,
					path,
					`bulk-${index}`,
					index,
					index,
				);
				store.exec(
					"INSERT INTO memory_registry (scope, memory_id, path, epoch, rev, kind, condition, conclusion, updated_at) VALUES (?, ?, ?, ?, 1, 'decision', ?, 'Bulk learning.', ?)",
					scope,
					id,
					path,
					epoch,
					`Bulk condition ${index}`,
					index,
				);
			}
			store.exec(
				"UPDATE meta SET value = CAST(CAST(value AS INTEGER) + CAST(? AS INTEGER) AS TEXT) WHERE key = 'live_file_count'",
				count,
			);
		});
	});
}

/** Open the record page of `scope` as the owner. */
export async function openRecords(
	bindings: Env,
	scope: string,
	query = "",
): Promise<{ response: Response; html: string; cookie: string }> {
	const response = await call(
		bindings,
		`/owner/memory/records?scope=${encodeURIComponent(scope)}${query}`,
		{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
	);
	return {
		response,
		html: await response.clone().text(),
		cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
	};
}

/** Hidden and selected values of one rendered record form. */
export interface RecordForm {
	/** CSRF value, scope and epoch of the form. */
	fields: Record<string, string>;
	/** Values of all `record` fields in page order. */
	records: string[];
	/** Cookie that binds the CSRF value to this browser. */
	cookie: string;
}

/** Read the record form of one page. Absent fields give empty text. */
export function recordForm(html: string, cookie: string): RecordForm {
	const form = html.match(/<form[^>]*records[^>]*>.*?<\/form>/s)?.[0] ?? "";
	/** Value of the first hidden field `name`. */
	const value = (name: string) =>
		form.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? "";
	return {
		fields: {
			csrf: value("csrf"),
			scope: value("scope"),
			epoch: value("epoch"),
		},
		records: [...form.matchAll(/name="record" value="([^"]*)"/g)].map(
			(match) => match[1] ?? "",
		),
		cookie,
	};
}

/** Post one record form as the owner browser does. `headers` replaces single headers. */
export async function postRecords(
	bindings: Env,
	step: "preview" | "delete",
	form: RecordForm,
	headers: Record<string, string> = {},
): Promise<{ response: Response; html: string; cookie: string }> {
	const response = await call(bindings, `/owner/memory/records/${step}`, {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			origin: ORIGIN,
			cookie: form.cookie,
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			...headers,
		},
		body: new URLSearchParams([
			...Object.entries(form.fields),
			...form.records.map((record) => ["record", record]),
		]),
	});
	return {
		response,
		html: await response.clone().text(),
		cookie: response.headers.get("set-cookie")?.split(";")[0] ?? form.cookie,
	};
}
