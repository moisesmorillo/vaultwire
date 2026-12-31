import type {
	BeginClientConsentResult,
	ClientKind,
	ListClientGrantsResult,
	ListClientsResult,
	RegisterClientGrantRequest,
} from "@vaultwire/protocol";
import {
	BeginClientConsentResultSchema,
	ListClientGrantsResultSchema,
	ListClientsResultSchema,
	OWNER_CLIENT_PAGE_MAX,
	OwnerCsrfConsumeRequestSchema,
	OwnerCsrfStateRequestSchema,
	RegisterClientGrantRequestSchema,
} from "@vaultwire/protocol";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Maximum durable OAuth clients in one vault registry. */
export const MAX_OAUTH_CLIENTS = 1_024;
/** Maximum durable OAuth grants across one vault registry. */
export const MAX_OAUTH_GRANTS = 8_192;
/** Maximum active provider consent fences in one vault registry. */
export const MAX_PENDING_CONSENTS = 1_024;
/** Provider consent records expire at the same ten-minute bound as their browser handle. */
const CONSENT_TTL_MS = 10 * 60 * 1_000;
/** Never-consented registrations become stale after 24 hours, in milliseconds. */
const STALE_CLIENT_AGE_MS = 24 * 60 * 60 * 1_000;
/** Maximum provider grants selected for cleanup by one owner request. */
export const MAX_GRANT_CLEANUP_BATCH = 16;
/** Returned clients or grants in one owner page when the request names no size. */
export const OWNER_PAGE_SIZE = 32;

/** SQLite client row used only inside the registry adapter. */
type ClientRow = {
	client_id: string;
	owner_subject: string;
	generation: number;
	name: string;
	created_at: number;
	last_seen_at: number | null;
	/** Kind from the latest consent; `NULL` for unknown and for rows older than schema 10. */
	kind: ClientKind | null;
};
/** SQLite grant row used only inside the registry adapter. */
type GrantRow = {
	grant_id: string;
	created_at: number;
	revoked: number;
	cleanup_pending: number;
};
/** SQLite grant identity used for bounded revocation cleanup. */
type GrantIdRow = { grant_id: string };

/** SQLite registry for owner client records and generation-fenced provider grants. */
export class SqliteClientRegistry {
	private readonly db;

	/** Create a registry session over the selected vault's native SQLite storage. */
	constructor(
		storage: DurableObjectStorage,
		private readonly now: () => number,
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Store one pending consent at the current client generation.
	 * The consent's derived name and kind replace the stored values, so a re-consent updates
	 * both; a `null` kind stores unknown. With `keepIdentity`, a stored client keeps its name
	 * and kind, and `name` and `kind` apply only to a new client row. The owner console
	 * consent uses it, so an owner login does not rename the plugin device.
	 */
	beginClientConsent(
		ownerSubject: string,
		clientId: string,
		name: string,
		kind: ClientKind | null,
		keepIdentity = false,
	): BeginClientConsentResult {
		return this.db.transaction((tx) => {
			let client = tx.all<ClientRow>(
				sql`SELECT * FROM client_generations WHERE client_id = ${clientId}`,
			)[0];
			if (!client) {
				const count =
					tx.all<{ count: number }>(
						"SELECT COUNT(*) AS count FROM client_generations",
					)[0]?.count ?? 0;
				if (count >= MAX_OAUTH_CLIENTS)
					throw new Error("Client registry is full");
				tx.run(
					sql`INSERT INTO client_generations (client_id, owner_subject, generation, name, created_at, last_seen_at, kind) VALUES (${clientId}, ${ownerSubject}, 0, ${name}, ${this.now()}, NULL, ${kind})`,
				);
				client = tx.all<ClientRow>(
					sql`SELECT * FROM client_generations WHERE client_id = ${clientId}`,
				)[0];
			}
			if (!client || client.owner_subject !== ownerSubject)
				throw new Error("Client owner does not match");
			if (!keepIdentity)
				tx.run(
					sql`UPDATE client_generations SET name = ${name}, kind = ${kind} WHERE client_id = ${clientId}`,
				);
			tx.run(
				sql`DELETE FROM client_consents WHERE created_at <= ${this.now() - CONSENT_TTL_MS}`,
			);
			const pendingCount =
				tx.all<{ count: number }>(
					sql`SELECT COUNT(*) AS count FROM client_consents`,
				)[0]?.count ?? 0;
			if (pendingCount >= MAX_PENDING_CONSENTS)
				throw new Error("Pending consent registry is full");
			const result = BeginClientConsentResultSchema.parse({
				generation: client.generation,
				consent_id: crypto.randomUUID(),
			});
			tx.run(
				sql`INSERT INTO client_consents (consent_id, client_id, owner_subject, generation, created_at) VALUES (${result.consent_id}, ${clientId}, ${ownerSubject}, ${result.generation}, ${this.now()})`,
			);
			return result;
		});
	}

	/** Record an actual provider grant only when its consent generation remains current. */
	registerClientGrant(input: RegisterClientGrantRequest): boolean {
		const request = RegisterClientGrantRequestSchema.parse(input);
		return this.db.transaction((tx) => {
			const client = tx.all<ClientRow>(
				sql`SELECT * FROM client_generations WHERE client_id = ${request.client_id}`,
			)[0];
			if (
				!client ||
				client.owner_subject !== request.owner_subject ||
				client.generation !== request.generation
			)
				return false;
			const prior = tx.all<{
				client_id: string;
				generation: number;
				consent_id: string;
			}>(
				sql`SELECT client_id, generation, consent_id FROM client_grants WHERE grant_id = ${request.grant_id}`,
			)[0];
			if (prior)
				return (
					prior.client_id === request.client_id &&
					prior.generation === request.generation &&
					prior.consent_id === request.consent_id
				);
			const consent = tx.all<{ consent_id: string }>(
				sql`SELECT consent_id FROM client_consents WHERE consent_id = ${request.consent_id} AND client_id = ${request.client_id} AND owner_subject = ${request.owner_subject} AND generation = ${request.generation}`,
			)[0];
			if (!consent) return false;
			const count =
				tx.all<{ count: number }>(
					"SELECT COUNT(*) AS count FROM client_grants",
				)[0]?.count ?? 0;
			if (count >= MAX_OAUTH_GRANTS) return false;
			tx.run(
				sql`INSERT INTO client_grants (client_id, grant_id, owner_subject, generation, consent_id, created_at, cleanup_pending) VALUES (${request.client_id}, ${request.grant_id}, ${request.owner_subject}, ${request.generation}, ${request.consent_id}, ${this.now()}, 0)`,
			);
			tx.run(
				sql`DELETE FROM client_consents WHERE consent_id = ${request.consent_id}`,
			);
			tx.run(
				sql`UPDATE client_generations SET last_seen_at = ${this.now()} WHERE client_id = ${request.client_id}`,
			);
			return true;
		});
	}

	/** Return whether this Vault retains a registration record for one grant. */
	hasRegisteredGrant(clientId: string, grantId: string): boolean {
		return this.db.transaction(
			(tx) =>
				tx.all<{ grant_id: string }>(
					sql`SELECT grant_id FROM client_grants
					WHERE client_id = ${clientId} AND grant_id = ${grantId}`,
				).length > 0,
		);
	}

	/**
	 * Read a finite owner page from retained registry records.
	 *
	 * Active counts exclude durable denial rows. Provider KV is not consulted, so
	 * these counts do not prove token presence, currency, expiry, or cleanup outcome.
	 *
	 * `limit` is the largest count of clients, from 1 through `OWNER_CLIENT_PAGE_MAX`. The
	 * answer then also has `previous_cursor`: the offset one page before, or `null` on the first
	 * page. Without `limit` the page holds {@link OWNER_PAGE_SIZE} clients and no such cursor.
	 * Throws on a cursor that is not an offset cursor and on a `limit` outside the bounds.
	 */
	listClients(
		ownerSubject: string,
		cursor?: string,
		limit?: number,
	): ListClientsResult {
		const offset = parsePageCursor(cursor);
		if (
			limit !== undefined &&
			(!Number.isInteger(limit) || limit < 1 || limit > OWNER_CLIENT_PAGE_MAX)
		)
			throw new Error("Invalid owner page size");
		const size = limit ?? OWNER_PAGE_SIZE;
		return this.db.transaction((tx) => {
			const total =
				tx.all<{ count: number }>(
					sql`SELECT COUNT(*) AS count FROM client_generations WHERE owner_subject = ${ownerSubject}`,
				)[0]?.count ?? 0;
			const page = tx.all<ClientRow>(
				sql`SELECT * FROM client_generations WHERE owner_subject = ${ownerSubject}
					ORDER BY CASE
						WHEN EXISTS (SELECT 1 FROM client_grants WHERE client_grants.client_id = client_generations.client_id
							AND NOT EXISTS (SELECT 1 FROM revoked_grants WHERE revoked_grants.grant_id = client_grants.grant_id)) THEN 0
						WHEN NOT EXISTS (SELECT 1 FROM client_grants WHERE client_grants.client_id = client_generations.client_id) THEN 1
						ELSE 2 END, client_id
					LIMIT ${size} OFFSET ${offset}`,
			);
			const clients = page.map((client) => {
				const grantCounts = tx.all<{
					retained: number;
					active: number | null;
					cleanupPending: number | null;
				}>(sql`SELECT
					COUNT(*) AS retained,
					SUM(CASE WHEN NOT EXISTS (
						SELECT 1 FROM revoked_grants WHERE revoked_grants.grant_id = client_grants.grant_id
					) THEN 1 ELSE 0 END) AS active,
					SUM(cleanup_pending) AS cleanupPending
				FROM client_grants WHERE client_id = ${client.client_id}`)[0];
				const grantCount = grantCounts?.retained ?? 0;
				return {
					client_id: client.client_id,
					name: client.name,
					kind: client.kind,
					generation: client.generation,
					created_at: client.created_at,
					last_seen_at: client.last_seen_at,
					grant_count: grantCount,
					active_grant_count: grantCounts?.active ?? 0,
					cleanup_pending_count: grantCounts?.cleanupPending ?? 0,
					grants: [],
					grants_cursor: null,
				};
			});
			return ListClientsResultSchema.parse({
				clients,
				next_cursor:
					offset + page.length < total ? `v1:${offset + page.length}` : null,
				...(limit === undefined
					? {}
					: {
							previous_cursor:
								offset > 0 ? `v1:${Math.max(offset - limit, 0)}` : null,
						}),
			});
		});
	}

	/**
	 * Read durable state for one finite page of the selected client's grant history.
	 *
	 * Revocation comes from DO denial rows. Cleanup state records provider cleanup
	 * progress and never removes the retained grant row.
	 */
	listClientGrants(
		ownerSubject: string,
		clientId: string,
		cursor?: string,
	): ListClientGrantsResult {
		const offset = parsePageCursor(cursor);
		return this.db.transaction((tx) => {
			const owner = tx.all<{ client_id: string }>(
				sql`SELECT client_id FROM client_generations WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
			)[0];
			if (!owner)
				return ListClientGrantsResultSchema.parse({
					grants: [],
					next_cursor: null,
				});
			const total =
				tx.all<{ count: number }>(
					sql`SELECT COUNT(*) AS count FROM client_grants WHERE client_id = ${clientId}`,
				)[0]?.count ?? 0;
			const grants = tx.all<GrantRow>(
				sql`SELECT client_grants.grant_id, client_grants.created_at, client_grants.cleanup_pending,
					CASE WHEN EXISTS (
						SELECT 1 FROM revoked_grants WHERE revoked_grants.grant_id = client_grants.grant_id
					) THEN 1 ELSE 0 END AS revoked
				FROM client_grants WHERE client_grants.client_id = ${clientId}
				ORDER BY client_grants.grant_id LIMIT ${OWNER_PAGE_SIZE} OFFSET ${offset}`,
			);
			return ListClientGrantsResultSchema.parse({
				grants: grants.map((grant) => ({
					grant_id: grant.grant_id,
					created_at: grant.created_at,
					revoked: grant.revoked === 1,
					cleanup_pending: grant.cleanup_pending === 1,
				})),
				next_cursor:
					offset + grants.length < total
						? `v1:${offset + grants.length}`
						: null,
			});
		});
	}

	/** Give the current generation of one client of the owner. `null` when no such client. */
	readClientGeneration(ownerSubject: string, clientId: string): number | null {
		return this.db.transaction(
			(tx) =>
				tx.all<{ generation: number }>(
					sql`SELECT generation FROM client_generations WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
				)[0]?.generation ?? null,
		);
	}

	/**
	 * Delete revoked registry records atomically, but retain durable grant denials.
	 * A positive generation records revocation. Active grants or pending cleanup prevent deletion.
	 * Vault files, revisions, changes, and receipts remain outside this operation.
	 * With `expectedGeneration`, the same transaction deletes nothing unless the client still
	 * has that generation.
	 */
	removeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration: number | null = null,
	): boolean {
		return this.db.transaction((tx) => {
			const removable = tx.all<{
				client_id: string;
			}>(sql`SELECT client_id FROM client_generations
				WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject} AND generation > 0
				AND (${expectedGeneration} IS NULL OR generation = ${expectedGeneration})
				AND NOT EXISTS (SELECT 1 FROM client_grants WHERE client_id = ${clientId}
					AND (cleanup_pending = 1 OR NOT EXISTS (
						SELECT 1 FROM revoked_grants WHERE revoked_grants.grant_id = client_grants.grant_id
					)))`)[0];
			if (!removable) return false;
			tx.run(sql`DELETE FROM client_consents WHERE client_id = ${clientId}`);
			tx.run(sql`DELETE FROM client_grants WHERE client_id = ${clientId}`);
			tx.run(
				sql`DELETE FROM client_generations WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
			);
			return true;
		});
	}

	/**
	 * Delete owner registrations older than 24 hours only without accepted grants or current consent.
	 * Both deletes share one transaction. The registry clock sets the age and consent boundaries.
	 */
	sweepStaleClients(ownerSubject: string): void {
		const now = this.now();
		this.db.transaction((tx) => {
			tx.run(sql`DELETE FROM client_consents WHERE client_id IN (
				SELECT client_id FROM client_generations WHERE owner_subject = ${ownerSubject}
				AND created_at < ${now - STALE_CLIENT_AGE_MS}
				AND NOT EXISTS (SELECT 1 FROM client_grants WHERE client_grants.client_id = client_generations.client_id)
				AND NOT EXISTS (SELECT 1 FROM client_consents WHERE client_consents.client_id = client_generations.client_id
					AND created_at > ${now - CONSENT_TTL_MS})
			)`);
			tx.run(sql`DELETE FROM client_generations WHERE owner_subject = ${ownerSubject}
				AND created_at < ${now - STALE_CLIENT_AGE_MS}
				AND NOT EXISTS (SELECT 1 FROM client_grants WHERE client_grants.client_id = client_generations.client_id)
				AND NOT EXISTS (SELECT 1 FROM client_consents WHERE client_consents.client_id = client_generations.client_id
					AND created_at > ${now - CONSENT_TTL_MS})`);
		});
	}

	/** Change the display name for one client owned by the configured Access subject. */
	renameClient(ownerSubject: string, clientId: string, name: string): boolean {
		return this.db.transaction((tx) => {
			const client = tx.all<{ client_id: string }>(
				sql`SELECT client_id FROM client_generations WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
			)[0];
			if (!client) return false;
			tx.run(
				sql`UPDATE client_generations SET name = ${name} WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
			);
			return true;
		});
	}

	/**
	 * Fence the client and deny all known grants in one atomic registry transaction.
	 *
	 * The callback issues six data statements. Its bounded scans touch at most 8,192
	 * client-grant rows per pass and 1,024 consent rows; only 16 cleanup IDs return.
	 * With `expectedGeneration`, the same transaction changes nothing and gives `null` unless
	 * the client still has that generation.
	 */
	revokeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration: number | null = null,
	): { generation: number; cleanupPending: boolean; grants: string[] } | null {
		return this.db.transaction((tx) => {
			const client = tx.all<ClientRow>(
				sql`SELECT * FROM client_generations WHERE client_id = ${clientId} AND owner_subject = ${ownerSubject}`,
			)[0];
			if (!client) return null;
			if (
				expectedGeneration !== null &&
				client.generation !== expectedGeneration
			)
				return null;
			if (!Number.isSafeInteger(client.generation + 1))
				throw new Error("Client generation is exhausted");
			const generation = client.generation + 1;
			tx.run(
				sql`UPDATE client_generations SET generation = ${generation} WHERE client_id = ${clientId}`,
			);
			tx.run(sql`DELETE FROM client_consents WHERE client_id = ${clientId}`);
			tx.run(
				sql`UPDATE client_grants SET cleanup_pending = 1 WHERE client_id = ${clientId} AND grant_id NOT IN (SELECT grant_id FROM revoked_grants)`,
			);
			const revokedAt = this.now();
			tx.run(
				sql`INSERT INTO revoked_grants (grant_id, at) SELECT grant_id, ${revokedAt} FROM client_grants WHERE client_id = ${clientId} ON CONFLICT(grant_id) DO NOTHING`,
			);
			const pendingRows = tx.all<GrantIdRow>(
				sql`SELECT grant_id FROM client_grants WHERE client_id = ${clientId} AND cleanup_pending = 1 ORDER BY grant_id LIMIT ${MAX_GRANT_CLEANUP_BATCH + 1}`,
			);
			const pending = pendingRows
				.slice(0, MAX_GRANT_CLEANUP_BATCH)
				.map(({ grant_id }) => grant_id);
			return {
				generation,
				cleanupPending: pendingRows.length > MAX_GRANT_CLEANUP_BATCH,
				grants: pending,
			};
		});
	}

	/** Record provider cleanup only after the provider confirms the grant removal. */
	markGrantCleanupComplete(clientId: string, grantId: string): void {
		this.db.transaction((tx) => {
			tx.run(
				sql`UPDATE client_grants SET cleanup_pending = 0 WHERE client_id = ${clientId} AND grant_id = ${grantId}`,
			);
		});
	}

	/** Store one browser-bound CSRF state with a bounded expiration. */
	storeOwnerCsrf(input: unknown): void {
		const request = OwnerCsrfStateRequestSchema.parse(input);
		this.db.transaction((tx) => {
			tx.run(
				sql`DELETE FROM owner_csrf_states WHERE expires_at < ${this.now()}`,
			);
			tx.run(
				sql`DELETE FROM owner_csrf_states WHERE owner_subject = ${request.owner_subject} AND browser_id = ${request.browser_id}`,
			);
			tx.run(
				sql`INSERT INTO owner_csrf_states (state, owner_subject, browser_id, expires_at) VALUES (${request.state}, ${request.owner_subject}, ${request.browser_id}, ${request.expires_at})`,
			);
		});
	}

	/** Consume one unexpired CSRF state for the same browser and owner. */
	consumeOwnerCsrf(input: unknown): boolean {
		const request = OwnerCsrfConsumeRequestSchema.parse(input);
		return this.db.transaction((tx) => {
			const row = tx.all<{ state: string }>(
				sql`SELECT state FROM owner_csrf_states WHERE state = ${request.state} AND browser_id = ${request.browser_id} AND owner_subject = ${request.owner_subject} AND expires_at > ${request.now}`,
			)[0];
			if (!row) return false;
			tx.run(
				sql`DELETE FROM owner_csrf_states WHERE state = ${request.state} AND browser_id = ${request.browser_id} AND owner_subject = ${request.owner_subject}`,
			);
			return true;
		});
	}
}

/** Decode a versioned offset cursor without accepting unbounded collection traversal. */
function parsePageCursor(cursor: string | undefined): number {
	if (cursor === undefined) return 0;
	const match = /^v1:(0|[1-9][0-9]{0,8})$/.exec(cursor);
	if (!match) throw new Error("Invalid owner page cursor");
	const offset = Number(match[1]);
	if (!Number.isSafeInteger(offset))
		throw new Error("Invalid owner page cursor");
	return offset;
}
