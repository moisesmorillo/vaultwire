/**
 * SQLite storage of memory enrollment and project binding (schema 11). Every write runs in one
 * synchronous transaction. Reads that decide authority run in the same synchronous call, so the
 * Durable Object input gate gives them one consistent snapshot.
 * @packageDocumentation
 */
import {
	MEMORY_PROJECT_LIST_MAX,
	type MemoryAuthorizationContext,
	type MemoryBindingChoices,
	type MemoryEnrollmentRequest,
	type MemoryEnrollmentResult,
	type MemoryHandshakeRequest,
	type MemoryOwnerOverview,
	type MemoryProjectSummary,
	normalizeGitRemote,
	type RegisterMemoryGrantRequest,
} from "@vaultwire/protocol";
import {
	decideMemoryHandshake,
	MEMORY_PILOT_MAX_PROJECTS,
	type MemoryGrantSnapshot,
	type MemoryHandshakeOutcome,
	memoryDisplayPath,
} from "@worker/application/memory";
import { invalidateMemoryProjection } from "@worker/infrastructure/sqlite/memory-projection";

/** One `memory_projects` row as SQLite returns it. */
type ProjectRow = {
	project_id: string;
	display_path: string;
	state: "active" | "suspended";
};

/** Joined authority row of one memory grant. */
type GrantRow = {
	role: MemoryGrantSnapshot["role"];
	project_id: string | null;
	remote_key: string | null;
	project_state: MemoryGrantSnapshot["projectState"];
	alias_state: MemoryGrantSnapshot["aliasState"];
	alias_project_id: string | null;
	alias_generation: number | null;
	enrollment_alias_generation: number | null;
};

/**
 * SQL condition on a `memory_grants` row `g`: the grant is live. Its client grant record still
 * exists, so the owner did not remove the client, and the Vault holds no revocation for it.
 */
export const LIVE_GRANT = `EXISTS (SELECT 1 FROM client_grants c WHERE c.grant_id = g.grant_id)
	AND NOT EXISTS (SELECT 1 FROM revoked_grants r WHERE r.grant_id = g.grant_id)`;

/**
 * Durable authority of one memory grant from the grant, enrollment, project and alias rows,
 * or `null` when the grant has no enrollment for this client.
 */
export function readMemoryGrantSnapshot(
	storage: DurableObjectStorage,
	context: MemoryAuthorizationContext,
): MemoryGrantSnapshot | null {
	const row = storage.sql
		.exec<GrantRow>(
			`SELECT e.role, e.project_id, e.remote_key, p.state AS project_state,
				a.state AS alias_state, a.project_id AS alias_project_id,
				a.generation AS alias_generation,
				e.alias_generation AS enrollment_alias_generation
			FROM memory_grants g
			JOIN memory_enrollments e ON e.consent_id = g.consent_id AND e.client_id = g.client_id
			LEFT JOIN memory_projects p ON p.project_id = e.project_id
			LEFT JOIN memory_aliases a ON a.remote_key = e.remote_key
			WHERE g.grant_id = ? AND g.client_id = ?`,
			context.grant_id,
			context.client_id,
		)
		.toArray()[0];
	return row
		? {
				role: row.role,
				projectId: row.project_id,
				remoteKey: row.remote_key,
				projectState: row.project_state,
				aliasState: row.alias_state,
				aliasProjectId: row.alias_project_id,
				aliasGeneration: row.alias_generation,
				enrollmentAliasGeneration: row.enrollment_alias_generation,
			}
		: null;
}

/** Result of an owner request to delete one project. */
export type MemoryProjectDeletion = "deleted" | "absent" | "in_use";

/** Memory enrollment, grant linking, handshake authority, and owner binding changes. */
export class SqliteMemoryAuthority {
	/**
	 * @param storage - Native storage of the Vault Durable Object. Schema 11 must be current.
	 * @param now - Clock in Unix milliseconds for row timestamps.
	 * @param newProjectId - Returns a fresh opaque 32-hex project ID. A reused ID fails the insert.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly now: () => number,
		private readonly newProjectId: () => string,
	) {}

	/** Bounded list of projects in display order. */
	private projects(): MemoryProjectSummary[] {
		return this.storage.sql
			.exec<ProjectRow>(
				"SELECT project_id, display_path, state FROM memory_projects ORDER BY display_path LIMIT ?",
				MEMORY_PROJECT_LIST_MAX,
			)
			.toArray()
			.map((row) => ({ ...row }));
	}

	/**
	 * Consent-page choices for one normalized remote key: the project of its active alias, if
	 * any, and every project. Reads only binding metadata, never memory content.
	 */
	bindingChoices(remoteKey: string): MemoryBindingChoices {
		const alias = this.storage.sql
			.exec<ProjectRow>(
				"SELECT p.project_id, p.display_path, p.state FROM memory_aliases a JOIN memory_projects p ON p.project_id = a.project_id WHERE a.remote_key = ? AND a.state = 'active'",
				remoteKey,
			)
			.toArray()[0];
		return { alias: alias ? { ...alias } : null, projects: this.projects() };
	}

	/**
	 * Write one owner-approved enrollment and, for project roles, the alias and a new project
	 * when the owner chose one. All rows commit together or not at all.
	 *
	 * Refusals write nothing: an invalid remote, a remote that is an active alias of another
	 * project, an absent or suspended chosen project, a new project beyond the memory project limit, or
	 * both display folder labels already in use. A withdrawn alias binds again only through
	 * this owner approval, never by itself. A new project deletes the memory projection marker, so
	 * a reconcile gives open issues under its folder their scope.
	 */
	enroll(request: MemoryEnrollmentRequest): MemoryEnrollmentResult {
		const at = this.now();
		if (request.role === "importer") {
			this.storage.sql.exec(
				"INSERT INTO memory_enrollments (consent_id, client_id, owner_subject, role, project_id, remote_key, created_at) VALUES (?, ?, ?, 'importer', NULL, NULL, ?)",
				request.consent_id,
				request.client_id,
				request.owner_subject,
				at,
			);
			return { ok: true, project_id: null };
		}
		const normalized = normalizeGitRemote(request.remote ?? "");
		if (!normalized.ok || request.project === undefined)
			return { ok: false, reason: "remote_invalid" };
		const { key, display } = normalized.remote;
		const choice = request.project;
		return this.storage.transactionSync((): MemoryEnrollmentResult => {
			const alias = this.storage.sql
				.exec<{ project_id: string; state: string }>(
					"SELECT project_id, state FROM memory_aliases WHERE remote_key = ?",
					key,
				)
				.toArray()[0];
			let projectId: string;
			if (choice.kind === "existing") {
				const project = this.storage.sql
					.exec<{ state: string }>(
						"SELECT state FROM memory_projects WHERE project_id = ?",
						choice.project_id,
					)
					.toArray()[0];
				if (project?.state !== "active")
					return { ok: false, reason: "project_unknown" };
				if (alias?.state === "active" && alias.project_id !== choice.project_id)
					return { ok: false, reason: "alias_conflict" };
				projectId = choice.project_id;
			} else {
				if (alias?.state === "active")
					return { ok: false, reason: "alias_conflict" };
				const count =
					this.storage.sql
						.exec<{ count: number }>(
							"SELECT COUNT(*) AS count FROM memory_projects",
						)
						.toArray()[0]?.count ?? 0;
				if (count >= MEMORY_PILOT_MAX_PROJECTS)
					return { ok: false, reason: "project_limit" };
				projectId = this.newProjectId();
				const displayPath = memoryDisplayPath(
					display,
					projectId,
					(path) =>
						this.storage.sql
							.exec(
								"SELECT 1 FROM memory_projects WHERE display_path = ?",
								path,
							)
							.toArray().length > 0,
				);
				if (displayPath === null)
					return { ok: false, reason: "display_path_taken" };
				this.storage.sql.exec(
					"INSERT INTO memory_projects (project_id, display_path, state, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)",
					projectId,
					displayPath,
					at,
					at,
				);
				invalidateMemoryProjection(this.storage);
			}
			this.storage.sql.exec(
				"INSERT INTO memory_aliases (remote_key, project_id, display, state, generation, approved_at, withdrawn_at) VALUES (?, ?, ?, 'active', 0, ?, NULL) ON CONFLICT(remote_key) DO UPDATE SET project_id = excluded.project_id, display = excluded.display, state = 'active', approved_at = excluded.approved_at, withdrawn_at = NULL",
				key,
				projectId,
				display,
				at,
			);
			const generation = this.storage.sql
				.exec<{ generation: number }>(
					"SELECT generation FROM memory_aliases WHERE remote_key = ?",
					key,
				)
				.one().generation;
			this.storage.sql.exec(
				"INSERT INTO memory_enrollments (consent_id, client_id, owner_subject, role, project_id, remote_key, alias_generation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				request.consent_id,
				request.client_id,
				request.owner_subject,
				request.role,
				projectId,
				key,
				generation,
				at,
			);
			return { ok: true, project_id: projectId };
		});
	}

	/**
	 * Whether {@link registerGrant} would accept the request. It reads only. The enrollment must
	 * exist for the same client and role, and the grant must be unlinked or linked to the same
	 * consent. The caller uses it before any other write of the token exchange.
	 */
	canRegisterGrant(request: RegisterMemoryGrantRequest): boolean {
		const enrollment = this.storage.sql
			.exec<{ client_id: string; role: string }>(
				"SELECT client_id, role FROM memory_enrollments WHERE consent_id = ?",
				request.consent_id,
			)
			.toArray()[0];
		if (
			enrollment?.client_id !== request.client_id ||
			enrollment.role !== request.role
		)
			return false;
		const existing = this.storage.sql
			.exec<{ consent_id: string }>(
				"SELECT consent_id FROM memory_grants WHERE grant_id = ?",
				request.grant_id,
			)
			.toArray()[0];
		return existing === undefined || existing.consent_id === request.consent_id;
	}

	/**
	 * Link one provider grant to its enrollment, when {@link canRegisterGrant} accepts it.
	 * Returns `"inserted"` when it wrote a new `memory_grants` row. A repeated call for the same
	 * grant and consent (a refresh) returns `"linked"` and writes nothing. A refusal returns
	 * `false`.
	 */
	registerGrant(
		request: RegisterMemoryGrantRequest,
	): "inserted" | "linked" | false {
		return this.storage.transactionSync(() => {
			if (!this.canRegisterGrant(request)) return false;
			const linked =
				this.storage.sql
					.exec(
						"SELECT 1 FROM memory_grants WHERE grant_id = ?",
						request.grant_id,
					)
					.toArray().length > 0;
			if (linked) return "linked";
			this.storage.sql.exec(
				"INSERT INTO memory_grants (grant_id, client_id, consent_id, created_at, last_used_at) VALUES (?, ?, ?, ?, NULL)",
				request.grant_id,
				request.client_id,
				request.consent_id,
				this.now(),
			);
			return "inserted";
		});
	}

	/**
	 * Decide one handshake from the durable grant, enrollment, project, alias and revocation
	 * rows. On success it records the grant's last use and returns the current epoch from the
	 * same synchronous snapshot.
	 */
	handshake(
		context: MemoryAuthorizationContext,
		request: MemoryHandshakeRequest,
	): MemoryHandshakeOutcome {
		const decision = decideMemoryHandshake({
			revoked: this.isRevoked(context.grant_id),
			grant: this.grantSnapshot(context),
			tokenScopes: context.scopes,
			remote: request.remote,
		});
		if (!decision.ok) return decision;
		const label = this.storage.sql
			.exec<{ display_path: string }>(
				"SELECT display_path FROM memory_projects WHERE project_id = ?",
				decision.projectId,
			)
			.toArray()[0]?.display_path;
		const epoch = this.storage.sql
			.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'epoch'")
			.toArray()[0]?.value;
		if (label === undefined || epoch === undefined)
			return { ok: false, code: "unbound" };
		this.storage.sql.exec(
			"UPDATE memory_grants SET last_used_at = ? WHERE grant_id = ?",
			this.now(),
			context.grant_id,
		);
		return {
			ok: true,
			result: { epoch, project_id: decision.projectId, scope_label: label },
		};
	}

	/** Durable authority of one memory grant. See {@link readMemoryGrantSnapshot}. */
	grantSnapshot(
		context: MemoryAuthorizationContext,
	): MemoryGrantSnapshot | null {
		return readMemoryGrantSnapshot(this.storage, context);
	}

	/** Whether the Vault holds a revocation row for the grant. */
	isRevoked(grantId: string): boolean {
		return (
			this.storage.sql
				.exec("SELECT 1 FROM revoked_grants WHERE grant_id = ?", grantId)
				.toArray().length > 0
		);
	}

	/** Owner overview: projects with their aliases and their counts of live grants. */
	overview(): MemoryOwnerOverview {
		return {
			projects: this.projects().map((project) => ({
				...project,
				aliases: this.storage.sql
					.exec<{
						remote_key: string;
						display: string;
						state: "active" | "withdrawn";
					}>(
						"SELECT remote_key, display, state FROM memory_aliases WHERE project_id = ? ORDER BY remote_key LIMIT ?",
						project.project_id,
						MEMORY_PROJECT_LIST_MAX,
					)
					.toArray()
					.map((alias) => ({ ...alias })),
				grants:
					this.storage.sql
						.exec<{ count: number }>(
							`SELECT COUNT(*) AS count FROM memory_grants g JOIN memory_enrollments e ON e.consent_id = g.consent_id WHERE e.project_id = ? AND ${LIVE_GRANT}`,
							project.project_id,
						)
						.toArray()[0]?.count ?? 0,
			})),
		};
	}

	/**
	 * Withdraw one active alias and add 1 to its withdrawal generation. Grants pinned to it then
	 * fail with `binding_mismatch`, also after a later re-approval, because their enrollment
	 * keeps the old generation. The row stays, so the key binds again only through a new owner
	 * approval. Returns `false` when no active alias has the key.
	 */
	withdrawAlias(remoteKey: string): boolean {
		const changed = this.storage.sql.exec(
			"UPDATE memory_aliases SET state = 'withdrawn', generation = generation + 1, withdrawn_at = ? WHERE remote_key = ? AND state = 'active'",
			this.now(),
			remoteKey,
		).rowsWritten;
		return changed > 0;
	}

	/**
	 * Suspend or resume one project. Returns `false` when the project is absent. The projection
	 * freezes the rows of a suspended project. A change to `active` also deletes the projection
	 * marker in the same transaction, so a reconcile applies the writes of the suspended period.
	 * The caller schedules that reconcile.
	 */
	setProjectState(projectId: string, state: "active" | "suspended"): boolean {
		return this.storage.transactionSync(() => {
			const previous = this.storage.sql
				.exec<{ state: string }>(
					"SELECT state FROM memory_projects WHERE project_id = ?",
					projectId,
				)
				.toArray()[0]?.state;
			if (previous === undefined) return false;
			this.storage.sql.exec(
				"UPDATE memory_projects SET state = ?, updated_at = ? WHERE project_id = ?",
				state,
				this.now(),
				projectId,
			);
			if (state === "active" && previous !== "active")
				invalidateMemoryProjection(this.storage);
			return true;
		});
	}

	/**
	 * Delete one project that holds nothing: no live grant, no open conflict and no ledger, registry
	 * or archive row. It removes the project, its enrollments, its resolved conflict rows and the
	 * links of its revoked or removed grants in one transaction. So an abandoned consent no longer holds a memory project slot.
	 * Alias rows stay as withdrawn tombstones, and an active alias gets a new generation. A key
	 * never loses its withdrawal generation, so an old grant never matches a later binding.
	 * In the same transaction, issues of the project lose their scope, and the memory projection
	 * marker is deleted, so the next reconcile pass checks the files of the former project folder.
	 * Returns `in_use` and writes nothing when the project holds anything.
	 */
	deleteProject(projectId: string): MemoryProjectDeletion {
		return this.storage.transactionSync((): MemoryProjectDeletion => {
			const exists =
				this.storage.sql
					.exec("SELECT 1 FROM memory_projects WHERE project_id = ?", projectId)
					.toArray().length > 0;
			if (!exists) return "absent";
			const held = this.storage.sql
				.exec<{ held: number }>(
					`SELECT
						EXISTS (SELECT 1 FROM memory_grants g JOIN memory_enrollments e ON e.consent_id = g.consent_id WHERE e.project_id = ?1 AND ${LIVE_GRANT})
						OR EXISTS (SELECT 1 FROM memory_ledger WHERE scope = ?1)
						OR EXISTS (SELECT 1 FROM memory_registry WHERE scope = ?1)
						OR EXISTS (SELECT 1 FROM memory_conflicts WHERE project_id = ?1 AND state = 'open')
						OR EXISTS (SELECT 1 FROM memory_archive WHERE project_id = ?1) AS held`,
					projectId,
				)
				.one().held;
			if (held) return "in_use";
			this.storage.sql.exec(
				"DELETE FROM memory_grants WHERE consent_id IN (SELECT consent_id FROM memory_enrollments WHERE project_id = ?)",
				projectId,
			);
			this.storage.sql.exec(
				"DELETE FROM memory_enrollments WHERE project_id = ?",
				projectId,
			);
			this.storage.sql.exec(
				"UPDATE memory_aliases SET state = 'withdrawn', generation = generation + 1, withdrawn_at = ? WHERE project_id = ? AND state = 'active'",
				this.now(),
				projectId,
			);
			this.storage.sql.exec(
				"DELETE FROM memory_conflicts WHERE project_id = ?",
				projectId,
			);
			this.storage.sql.exec(
				"DELETE FROM memory_import_items WHERE project_id = ?",
				projectId,
			);
			this.storage.sql.exec(
				"DELETE FROM memory_projects WHERE project_id = ?",
				projectId,
			);
			this.storage.sql.exec(
				"UPDATE memory_issues SET scope = NULL WHERE scope = ?",
				projectId,
			);
			invalidateMemoryProjection(this.storage);
			return "deleted";
		});
	}
}
