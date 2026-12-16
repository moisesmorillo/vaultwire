/**
 * Current memory records of one scope for the owner record page. A record is in the list only when
 * the registry, the ledger and the live file name the same revision, so the shown text is the text
 * that recall serves.
 * @packageDocumentation
 */
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";
import type {
	MemoryRecordEntry,
	MemoryRecordsView,
} from "@worker/application/memory-owner";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	MEMORY_REGISTRY_READ_MAX,
	type MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Label and state of one known scope. */
interface RecordScope {
	/** Project folder or the general label, unescaped. */
	label: string;
	/** Whether the owner suspended the project. General is never suspended. */
	suspended: boolean;
}

/** One joined record row as SQLite returns it. */
type RecordRow = {
	memory_id: string;
	ledger_rev: number;
	kind: string;
	condition: string;
	conclusion: string;
	created_at: number;
	writer: string;
};

/** Record list of the owner page in one Vault Durable Object. */
export class SqliteMemoryRecords {
	private readonly db;

	/**
	 * Bind the list to the Vault storage. It reads and writes nothing at construction.
	 *
	 * @param storage - Native storage of the Vault. The current schema must be ready.
	 * @param projection - The memory projection that the other writers use.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly projection: MemoryProjection,
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Read the current records of one scope in one transaction, newest first. `scope` is a project
	 * ID or `general`. `null` for an unknown scope. A scope has at most 128 active records, and
	 * the read stops at {@link MEMORY_REGISTRY_READ_MAX}.
	 */
	read(scope: string): MemoryRecordsView | null {
		return this.db.transaction((tx) => {
			const known = this.scope(scope);
			if (known === null) return null;
			return {
				scope,
				...known,
				epoch: this.epoch(),
				complete: !this.projection.needsReconcile(tx as VaultTransaction),
				suppressed: this.storage.sql
					.exec<{ count: number }>(
						"SELECT COUNT(*) AS count FROM memory_ledger WHERE scope = ? AND state = 'suppressed'",
						scope,
					)
					.one().count,
				records: this.records(scope),
			};
		});
	}

	/** Label and state of `scope`, or `null` when no such project exists. */
	private scope(scope: string): RecordScope | null {
		if (scope === MEMORY_GENERAL_SCOPE)
			return { label: "General memory", suspended: false };
		const project = this.storage.sql
			.exec<{ display_path: string; state: string }>(
				"SELECT display_path, state FROM memory_projects WHERE project_id = ?",
				scope,
			)
			.toArray()[0];
		return project
			? {
					label: project.display_path,
					suspended: project.state === "suspended",
				}
			: null;
	}

	/** Current vault epoch. */
	private epoch(): string {
		return this.storage.sql
			.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'epoch'")
			.one().value;
	}

	/** Records of `scope` whose registry row, ledger head and live file agree, newest first. */
	private records(scope: string): MemoryRecordEntry[] {
		return this.storage.sql
			.exec<RecordRow>(
				`SELECT l.memory_id, l.ledger_rev, r.kind, r.condition, r.conclusion, l.created_at,
					COALESCE(NULLIF(TRIM(c.name), ''), f.origin) AS writer
				FROM memory_registry r
				JOIN memory_ledger l ON l.scope = r.scope AND l.memory_id = r.memory_id
				JOIN files f ON f.path = l.path
				LEFT JOIN client_generations c ON c.client_id = f.origin
				WHERE r.scope = ? AND r.epoch = ? AND l.state = 'current' AND f.deleted = 0
					AND f.rev = l.head_rev AND r.rev = l.head_rev
				ORDER BY l.created_at DESC, l.memory_id DESC LIMIT ?`,
				scope,
				this.epoch(),
				MEMORY_REGISTRY_READ_MAX,
			)
			.toArray()
			.map((row) => ({
				memoryId: row.memory_id,
				ledgerRev: row.ledger_rev,
				kind: row.kind,
				condition: row.condition,
				learning: row.conclusion,
				learnedAt: row.created_at,
				writer: row.writer,
			}));
	}
}
