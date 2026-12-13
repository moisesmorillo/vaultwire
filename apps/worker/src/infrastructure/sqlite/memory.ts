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
};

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
	 * project, an absent or suspended chosen project, a new project beyond the pilot limit, or
	 * both display folder labels already in use. A withdrawn alias binds again only through
	 * this owner approval, never by itself.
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
			}
			this.storage.sql.exec(
				"INSERT INTO memory_aliases (remote_key, project_id, display, state, approved_at, withdrawn_at) VALUES (?, ?, ?, 'active', ?, NULL) ON CONFLICT(remote_key) DO UPDATE SET project_id = excluded.project_id, display = excluded.display, state = 'active', approved_at = excluded.approved_at, withdrawn_at = NULL",
				key,
				projectId,
				display,
				at,
			);
			this.storage.sql.exec(
				"INSERT INTO memory_enrollments (consent_id, client_id, owner_subject, role, project_id, remote_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
				request.consent_id,
				request.client_id,
				request.owner_subject,
				request.role,
				projectId,
				key,
				at,
			);
			return { ok: true, project_id: projectId };
		});
	}

	/**
	 * Link one provider grant to its enrollment. The enrollment must exist for the same client
	 * and role. A repeated call for the same grant and consent returns `true` (refresh). A grant
	 * already linked to another consent returns `false`.
	 */
	registerGrant(request: RegisterMemoryGrantRequest): boolean {
		return this.storage.transactionSync(() => {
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
			if (existing) return existing.consent_id === request.consent_id;
			this.storage.sql.exec(
				"INSERT INTO memory_grants (grant_id, client_id, consent_id, created_at, last_used_at) VALUES (?, ?, ?, ?, NULL)",
				request.grant_id,
				request.client_id,
				request.consent_id,
				this.now(),
			);
			return true;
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
		const revoked = this.isRevoked(context.grant_id);
		const row = this.storage.sql
			.exec<GrantRow>(
				`SELECT e.role, e.project_id, e.remote_key, p.state AS project_state,
					a.state AS alias_state, a.project_id AS alias_project_id
				FROM memory_grants g
				JOIN memory_enrollments e ON e.consent_id = g.consent_id AND e.client_id = g.client_id
				LEFT JOIN memory_projects p ON p.project_id = e.project_id
				LEFT JOIN memory_aliases a ON a.remote_key = e.remote_key
				WHERE g.grant_id = ? AND g.client_id = ?`,
				context.grant_id,
				context.client_id,
			)
			.toArray()[0];
		const decision = decideMemoryHandshake({
			revoked,
			grant: row
				? {
						role: row.role,
						projectId: row.project_id,
						remoteKey: row.remote_key,
						projectState: row.project_state,
						aliasState: row.alias_state,
						aliasProjectId: row.alias_project_id,
					}
				: null,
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

	/** Whether the Vault holds a revocation row for the grant. */
	isRevoked(grantId: string): boolean {
		return (
			this.storage.sql
				.exec("SELECT 1 FROM revoked_grants WHERE grant_id = ?", grantId)
				.toArray().length > 0
		);
	}

	/** Owner overview: projects with their aliases and linked grant counts. */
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
							"SELECT COUNT(*) AS count FROM memory_grants g JOIN memory_enrollments e ON e.consent_id = g.consent_id WHERE e.project_id = ?",
							project.project_id,
						)
						.toArray()[0]?.count ?? 0,
			})),
		};
	}

	/**
	 * Withdraw one active alias. Grants pinned to it then fail with `binding_mismatch`. The row
	 * stays, so the key binds again only through a new owner approval. Returns `false` when no
	 * active alias has the key.
	 */
	withdrawAlias(remoteKey: string): boolean {
		const changed = this.storage.sql.exec(
			"UPDATE memory_aliases SET state = 'withdrawn', withdrawn_at = ? WHERE remote_key = ? AND state = 'active'",
			this.now(),
			remoteKey,
		).rowsWritten;
		return changed > 0;
	}

	/** Suspend or resume one project. Returns `false` when the project is absent. */
	setProjectState(projectId: string, state: "active" | "suspended"): boolean {
		return (
			this.storage.sql.exec(
				"UPDATE memory_projects SET state = ?, updated_at = ? WHERE project_id = ?",
				state,
				this.now(),
				projectId,
			).rowsWritten > 0
		);
	}
}
