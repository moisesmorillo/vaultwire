/**
 * Synthetic memory records of the owner record tests: an enrolled project, real captures, bulk
 * rows, and the requests of the owner API that list, preview and delete records.
 * @packageDocumentation
 */
import { runInDurableObject } from "cloudflare:test";
import type { OwnerApiMemoryRecords } from "@vaultwire/protocol";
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
	settleMemoryReconcile,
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
	await settleMemoryReconcile(bindings);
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
				const path = `Agents/Memory/repos/${PROJECT_PATH}/${id}.md`;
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

/** Path prefix of the owner API. */
const OWNER_API = "/owner/api/v1";

/** One answer of the owner API with its JSON text and its parsed body. */
export interface ApiAnswer<T> {
	/** The response. Its body is already read. */
	response: Response;
	/** Body text. The tests search it for text that must be absent. */
	text: string;
	/** Parsed body of a 200 answer, else `null`. */
	view: T | null;
	/** Error code of a refusal, else `null`. */
	code: string | null;
}

/** Read the text of a response and parse it by its status. */
async function answerOf<T>(response: Response): Promise<ApiAnswer<T>> {
	const text = await response.text();
	let body: unknown = null;
	try {
		body = JSON.parse(text);
	} catch {
		// A guard before the API, such as the Access check of a page, answers in plain text.
	}
	return {
		response,
		text,
		view: response.ok ? (body as T) : null,
		code:
			!response.ok && body && typeof body === "object"
				? ((body as { code?: string }).code ?? null)
				: null,
	};
}

/** Read the records of `scope` through the owner API as the owner. */
export async function openRecords(
	bindings: Env,
	scope: string,
): Promise<ApiAnswer<OwnerApiMemoryRecords>> {
	return answerOf(
		await call(
			bindings,
			`${OWNER_API}/memory/records?scope=${encodeURIComponent(scope)}`,
			{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
		),
	);
}

/** One browser state of the owner API: the CSRF value and the cookie that binds it. */
export interface OwnerState {
	/** CSRF value of one change. */
	csrf: string;
	/** `name=value` of the browser cookie. */
	cookie: string;
}

/** Request a new CSRF state as the console does before each change. */
export async function openOwnerState(bindings: Env): Promise<OwnerState> {
	const response = await call(bindings, `${OWNER_API}/csrf`, {
		method: "POST",
		headers: {
			origin: ORIGIN,
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
		},
	});
	expect(response.status).toBe(200);
	return {
		csrf: ((await response.json()) as { csrf: string }).csrf,
		cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
	};
}

/** A record selection of the owner API: the scope, the epoch and the exact record revisions. */
export interface RecordSelection {
	/** Project ID or `general`. */
	scope: string;
	/** Vault epoch that the list showed. */
	epoch: string;
	/** Selected records at the revisions that the list showed. */
	items: { memory_id: string; ledger_rev: number }[];
}

/** Select every record of a list, as the console does for checked rows. */
export function selectionOf(view: OwnerApiMemoryRecords): RecordSelection {
	return {
		scope: view.scope,
		epoch: view.epoch,
		items: view.records.map((record) => ({
			memory_id: record.memory_id,
			ledger_rev: record.ledger_rev,
		})),
	};
}

/**
 * Send one owner API change with the given state. Without `state` it requests a new one first,
 * as the console does. `headers` replaces single headers.
 */
export async function postOwnerApi<T>(
	bindings: Env,
	path: string,
	body: unknown,
	state?: OwnerState,
	headers: Record<string, string> = {},
): Promise<ApiAnswer<T>> {
	const used = state ?? (await openOwnerState(bindings));
	return answerOf(
		await call(bindings, `${OWNER_API}${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: ORIGIN,
				cookie: used.cookie,
				"x-vaultwire-csrf": used.csrf,
				"Cf-Access-Jwt-Assertion": await ownerAssertion(),
				...headers,
			},
			body: JSON.stringify(body),
		}),
	);
}

/** Preview or delete one record selection through the owner API. */
export function postRecords(
	bindings: Env,
	step: "preview" | "delete",
	selection: unknown,
	state?: OwnerState,
	headers: Record<string, string> = {},
): Promise<ApiAnswer<OwnerApiMemoryRecords & { deleted?: number }>> {
	return postOwnerApi(
		bindings,
		`/memory/records/${step}`,
		selection,
		state,
		headers,
	);
}
