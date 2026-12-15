/**
 * SQLite storage of the owner memory controls: the owner revision and the kill switches per grant
 * (schema 12), and the semantic budget (schema 19). The caller runs each owner change in one
 * synchronous transaction, so the revision check, the change and the new revision commit together.
 * @packageDocumentation
 */
import type {
	MemoryGrantControls,
	MemoryOwnerGrant,
	MemoryOwnerIssue,
	MemorySemanticBudget,
} from "@vaultwire/protocol";
import {
	MEMORY_OWNER_GRANT_LIST_MAX,
	MEMORY_OWNER_ISSUE_LIST_MAX,
} from "@vaultwire/protocol";
import { MEMORY_PILOT_ROOT } from "@worker/application/memory-notes";
import {
	MEMORY_ADMIN_LIST_MAX,
	type MemoryAdminView,
	type MemoryOpenConflict,
} from "@worker/application/memory-owner";
import { MEMORY_SEMANTIC_BUDGET_DEFAULT } from "@worker/application/memory-semantic";
import { LIVE_GRANT } from "@worker/infrastructure/sqlite/memory";

/** One open `memory_issues` row as SQLite returns it. */
type OpenIssueRow = {
	kind: MemoryOwnerIssue["kind"];
	scope: MemoryOwnerIssue["scope"];
	subject: string;
	created_at: number;
};

/** One joined live memory grant row as SQLite returns it. */
type OwnerGrantRow = {
	grant_id: string;
	client_id: string;
	client_name: string;
	role: MemoryOwnerGrant["role"];
	project_id: string | null;
	created_at: number;
	last_used_at: number | null;
	capture_enabled: number;
	recall_enabled: number;
};

/** Owner revision, budget, live grants and kill switches of the memory authority. */
export class SqliteMemoryOwner {
	/**
	 * @param storage - Native storage of the Vault Durable Object. The current schema must be ready.
	 * @param now - Clock in Unix milliseconds for row timestamps.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly now: () => number,
	) {}

	/** Current owner revision. `0` before the first owner change. */
	revision(): number {
		return (
			this.storage.sql
				.exec<{ owner_revision: number }>(
					"SELECT owner_revision FROM memory_owner_state WHERE singleton = 1",
				)
				.toArray()[0]?.owner_revision ?? 0
		);
	}

	/** Budget that the owner set, or `null` when the owner never set one. */
	private ownerBudget(): MemorySemanticBudget | null {
		return (
			this.storage.sql
				.exec<MemorySemanticBudget>(
					"SELECT daily_recalls, monthly_recalls FROM memory_semantic_budget WHERE singleton = 1",
				)
				.toArray()[0] ?? null
		);
	}

	/** Current semantic budget: the owner value, zero included, or the default. */
	budget(): MemorySemanticBudget {
		return this.ownerBudget() ?? { ...MEMORY_SEMANTIC_BUDGET_DEFAULT };
	}

	/** Origin of {@link budget}: `owner` after the owner set a value, else `default`. */
	budgetSource(): "default" | "owner" {
		return this.ownerBudget() === null ? "default" : "owner";
	}

	/**
	 * Add 1 to the owner revision and return the new value. Call it inside the transaction of
	 * the owner change, so a failed change keeps the old revision. The zero values fill the two
	 * budget columns that schema 19 replaced.
	 */
	bump(): number {
		const next = this.revision() + 1;
		this.storage.sql.exec(
			`INSERT INTO memory_owner_state (singleton, owner_revision, daily_recalls, monthly_recalls, updated_at)
				VALUES (1, ?, 0, 0, ?)
				ON CONFLICT(singleton) DO UPDATE SET owner_revision = excluded.owner_revision, updated_at = excluded.updated_at`,
			next,
			this.now(),
		);
		return next;
	}

	/**
	 * Open memory issues, newest first, at most {@link MEMORY_OWNER_ISSUE_LIST_MAX}. Issues of one
	 * opening time follow `issue_id` in descending order, so the order is stable. The read
	 * uses the open range of the `(state, created_at)` index. The projection caps that range at
	 * the open maximum plus one overflow marker, so the list holds every open issue. An issue
	 * is a server observation, not an owner change, so it never moves the owner revision.
	 */
	openIssues(): MemoryOwnerIssue[] {
		return this.storage.sql
			.exec<OpenIssueRow>(
				`SELECT kind, scope, subject, created_at FROM memory_issues
					WHERE state = 'open' ORDER BY created_at DESC, issue_id DESC LIMIT ?`,
				MEMORY_OWNER_ISSUE_LIST_MAX,
			)
			.toArray()
			.map((row) => ({
				kind: row.kind,
				scope: row.scope,
				subject: row.subject,
				first_seen: row.created_at,
			}));
	}

	/**
	 * Open conflicts of the enrolled projects, newest first, at most
	 * {@link MEMORY_ADMIN_LIST_MAX}. The read uses one open range of the
	 * `(project_id, state)` index per project.
	 */
	openConflicts(): MemoryOpenConflict[] {
		return this.storage.sql
			.exec<{
				conflict_id: string;
				project_id: string;
				path: string;
				created_at: number;
			}>(
				`SELECT conflict_id, project_id, path, created_at FROM memory_conflicts
					WHERE project_id IN (SELECT project_id FROM memory_projects) AND state = 'open'
					ORDER BY created_at DESC, conflict_id DESC LIMIT ?`,
				MEMORY_ADMIN_LIST_MAX,
			)
			.toArray()
			.map((row) => ({
				conflictId: row.conflict_id,
				projectId: row.project_id,
				path: row.path,
				createdAt: row.created_at,
			}));
	}

	/**
	 * Mark one open conflict as resolved, so its slot is free. It changes no file: the note of the
	 * current head and the conflict note both stay. Returns `false` and writes nothing when the
	 * conflict is absent or already resolved.
	 */
	resolveConflict(conflictId: string): boolean {
		return (
			this.storage.sql
				.exec(
					"UPDATE memory_conflicts SET state = 'resolved', resolved_at = ? WHERE conflict_id = ? AND state = 'open' RETURNING 1",
					this.now(),
					conflictId,
				)
				.toArray().length > 0
		);
	}

	/**
	 * Live files under the quarantine folder in path order. It reads one primary-key range of
	 * `files` and at most one row more than {@link MEMORY_ADMIN_LIST_MAX} live rows.
	 */
	quarantineFiles(): MemoryAdminView["quarantine"] {
		const paths = this.storage.sql
			.exec<{ path: string }>(
				"SELECT path FROM files WHERE path >= ? AND path < ? AND deleted = 0 ORDER BY path LIMIT ?",
				`${MEMORY_PILOT_ROOT}quarantine/`,
				`${MEMORY_PILOT_ROOT}quarantine0`,
				MEMORY_ADMIN_LIST_MAX + 1,
			)
			.toArray()
			.map((row) => row.path);
		return {
			paths: paths.slice(0, MEMORY_ADMIN_LIST_MAX),
			more: paths.length > MEMORY_ADMIN_LIST_MAX,
		};
	}

	/** Store a new semantic budget. The caller validated it and bumps the revision. */
	setBudget(budget: MemorySemanticBudget): void {
		this.storage.sql.exec(
			`INSERT INTO memory_semantic_budget (singleton, daily_recalls, monthly_recalls, updated_at)
				VALUES (1, ?, ?, ?)
				ON CONFLICT(singleton) DO UPDATE SET daily_recalls = excluded.daily_recalls, monthly_recalls = excluded.monthly_recalls, updated_at = excluded.updated_at`,
			budget.daily_recalls,
			budget.monthly_recalls,
			this.now(),
		);
	}

	/**
	 * Client that holds one live memory grant, or `null` when the grant is absent, not a memory
	 * grant, revoked or removed.
	 */
	liveGrantClient(grantId: string): string | null {
		return (
			this.storage.sql
				.exec<{ client_id: string }>(
					`SELECT g.client_id FROM memory_grants g WHERE g.grant_id = ? AND ${LIVE_GRANT}`,
					grantId,
				)
				.toArray()[0]?.client_id ?? null
		);
	}

	/**
	 * Store the kill switches of one live memory grant. Returns `false` and writes nothing when
	 * the grant is not live.
	 */
	setControls(grantId: string, controls: MemoryGrantControls): boolean {
		if (this.liveGrantClient(grantId) === null) return false;
		this.storage.sql.exec(
			`INSERT INTO memory_grant_controls (grant_id, capture_enabled, recall_enabled, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(grant_id) DO UPDATE SET capture_enabled = excluded.capture_enabled, recall_enabled = excluded.recall_enabled, updated_at = excluded.updated_at`,
			grantId,
			controls.capture_enabled ? 1 : 0,
			controls.recall_enabled ? 1 : 0,
			this.now(),
		);
		return true;
	}

	/**
	 * Record `grantId` as the current owner console grant of `clientId`. When the client had
	 * another owner grant, remove its client grant record, so repeated approvals do not fill the
	 * grant registry. A prior record with `cleanup_pending = 1` stays, because it still holds a
	 * provider cleanup obligation. The console refuses the older token in both cases, because it
	 * is no longer the current owner grant. Run it in the transaction that registers the new
	 * grant. A replay of the same grant changes nothing.
	 */
	replaceOwnerGrant(clientId: string, grantId: string): void {
		const prior = this.storage.sql
			.exec<{ grant_id: string }>(
				"SELECT grant_id FROM memory_owner_grants WHERE client_id = ?",
				clientId,
			)
			.toArray()[0]?.grant_id;
		if (prior === grantId) return;
		if (prior !== undefined)
			this.storage.sql.exec(
				"DELETE FROM client_grants WHERE client_id = ? AND grant_id = ? AND cleanup_pending = 0",
				clientId,
				prior,
			);
		this.storage.sql.exec(
			`INSERT INTO memory_owner_grants (client_id, grant_id, created_at) VALUES (?, ?, ?)
				ON CONFLICT(client_id) DO UPDATE SET grant_id = excluded.grant_id, created_at = excluded.created_at`,
			clientId,
			grantId,
			this.now(),
		);
	}

	/**
	 * Whether `grantId` is the current owner console grant of `clientId`: the Vault keeps its
	 * client grant record, holds no revocation for it, and records it as the client's owner
	 * grant. The revocation row decides, so a revoked client fails here before provider KV
	 * cleanup removes its token.
	 */
	isCurrentOwnerGrant(clientId: string, grantId: string): boolean {
		return (
			this.storage.sql
				.exec(
					`SELECT 1 FROM memory_owner_grants o
					JOIN client_grants c ON c.client_id = o.client_id AND c.grant_id = o.grant_id
					WHERE o.client_id = ? AND o.grant_id = ?
					AND NOT EXISTS (SELECT 1 FROM revoked_grants r WHERE r.grant_id = o.grant_id)`,
					clientId,
					grantId,
				)
				.toArray().length > 0
		);
	}

	/**
	 * Whether `clientId` holds a memory grant link (in any state) or an owner console grant
	 * record. The Vault reads it before a client revocation or removal, so only a change that
	 * can touch the owner state adds 1 to the owner revision.
	 */
	holdsMemoryGrant(clientId: string): boolean {
		return (
			this.storage.sql
				.exec(
					`SELECT 1 WHERE EXISTS (SELECT 1 FROM memory_grants WHERE client_id = ?)
					OR EXISTS (SELECT 1 FROM memory_owner_grants WHERE client_id = ?)`,
					clientId,
					clientId,
				)
				.toArray().length > 0
		);
	}

	/**
	 * Delete the owner control rows whose grant is gone: kill switches without a client grant
	 * record or a memory grant link, and owner grant records without their client grant record.
	 * Run it in the transaction that removes a client or a project. Both tables are bounded by
	 * the grant registry, so one pass is bounded too.
	 */
	pruneDetachedRows(): void {
		this.storage.sql.exec(
			`DELETE FROM memory_grant_controls
			WHERE NOT EXISTS (SELECT 1 FROM client_grants c WHERE c.grant_id = memory_grant_controls.grant_id)
			OR NOT EXISTS (SELECT 1 FROM memory_grants g WHERE g.grant_id = memory_grant_controls.grant_id)`,
		);
		this.storage.sql.exec(
			`DELETE FROM memory_owner_grants
			WHERE NOT EXISTS (SELECT 1 FROM client_grants c
				WHERE c.client_id = memory_owner_grants.client_id AND c.grant_id = memory_owner_grants.grant_id)`,
		);
	}

	/** Kill switches of one grant. Both are on when the owner never changed them. */
	controls(grantId: string): MemoryGrantControls {
		const row = this.storage.sql
			.exec<{ capture_enabled: number; recall_enabled: number }>(
				"SELECT capture_enabled, recall_enabled FROM memory_grant_controls WHERE grant_id = ?",
				grantId,
			)
			.toArray()[0];
		return {
			capture_enabled: row === undefined || row.capture_enabled === 1,
			recall_enabled: row === undefined || row.recall_enabled === 1,
		};
	}

	/**
	 * Live memory grants, newest first, at most {@link MEMORY_OWNER_GRANT_LIST_MAX}. Each row has
	 * the stored client name, the enrollment role and project, and its kill switches.
	 */
	grants(): MemoryOwnerGrant[] {
		return this.storage.sql
			.exec<OwnerGrantRow>(
				`SELECT g.grant_id, g.client_id, COALESCE(cg.name, '') AS client_name, e.role,
					e.project_id, g.created_at, g.last_used_at,
					COALESCE(k.capture_enabled, 1) AS capture_enabled,
					COALESCE(k.recall_enabled, 1) AS recall_enabled
				FROM memory_grants g
				JOIN memory_enrollments e ON e.consent_id = g.consent_id AND e.client_id = g.client_id
				LEFT JOIN client_generations cg ON cg.client_id = g.client_id
				LEFT JOIN memory_grant_controls k ON k.grant_id = g.grant_id
				WHERE ${LIVE_GRANT}
				ORDER BY g.created_at DESC, g.grant_id
				LIMIT ?`,
				MEMORY_OWNER_GRANT_LIST_MAX,
			)
			.toArray()
			.map((row) => ({
				grant_id: row.grant_id,
				client_id: row.client_id,
				client_name: row.client_name,
				role: row.role,
				project_id: row.project_id,
				created_at: row.created_at,
				last_used_at: row.last_used_at,
				capture_enabled: row.capture_enabled === 1,
				recall_enabled: row.recall_enabled === 1,
			}));
	}
}
