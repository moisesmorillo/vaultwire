/**
 * Current memory records of one scope for the owner record pages, and their deletion. A record is
 * in the list only when the registry, the ledger and the live file name the same revision, so the
 * shown text is the text that recall serves. The deletion accepts only records of that list.
 * @packageDocumentation
 */
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";
import type {
	MemoryDeletion,
	MemoryDeletionOutcome,
	MemoryRecordEntry,
	MemoryRecordsView,
} from "@worker/application/memory-owner";
import {
	MEMORY_REGISTRY_READ_MAX,
	type MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	memoryLedger,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { publishTombstoneAt } from "@worker/infrastructure/sqlite/text-publication";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/**
 * Origin of the feed row and the revision of an owner deletion. No OAuth client has this ID, so
 * each device applies the deletion.
 */
const OWNER_ORIGIN = "owner-console";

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
	path: string;
	ledger_rev: number;
	kind: string;
	condition: string;
	conclusion: string;
	created_at: number;
	writer: string;
};

/** Record list and record deletion of the owner pages in one Vault Durable Object. */
export class SqliteMemoryRecords {
	private readonly db;

	/**
	 * Bind the records to the Vault storage. It reads and writes nothing at construction.
	 *
	 * @param storage - Native storage of the Vault. The current schema must be ready.
	 * @param projection - The memory projection that the other writers use.
	 * @param now - Clock in Unix milliseconds.
	 */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly projection: MemoryProjection,
		private readonly now: () => number,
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
				complete: !this.projection.needsReconcile(tx),
				suppressed: this.storage.sql
					.exec<{ count: number }>(
						"SELECT COUNT(*) AS count FROM memory_ledger WHERE scope = ? AND state = 'suppressed'",
						scope,
					)
					.one().count,
				records: this.rows(scope).map(entryOf),
			};
		});
	}

	/**
	 * Delete the selected records in one transaction, by the path of an ordinary note delete: a file
	 * tombstone, then the projection, which retires the ledger row, removes the registry row and the
	 * local vector, and opens the vector delete. The history keeps the old text.
	 *
	 * It deletes nothing unless each record is still in the list at its observed ledger revision. A
	 * new head revision changes the ledger revision, so the owner deletes only text that the page
	 * showed. Unlike an ordinary delete, a projection that fails or leaves a record current throws
	 * and rolls back every record, so a success always means that recall lost them all.
	 */
	delete(request: MemoryDeletion): MemoryDeletionOutcome {
		return this.db.transaction((tx): MemoryDeletionOutcome => {
			const known = this.scope(request.scope);
			if (known === null) return { ok: false, code: "not_found" };
			if (known.suspended) return { ok: false, code: "suspended" };
			if (request.epoch !== this.epoch()) return { ok: false, code: "changed" };
			const current = new Map(
				this.rows(request.scope).map((row) => [row.memory_id, row]),
			);
			const paths: string[] = [];
			for (const item of request.items) {
				const row = current.get(item.memory_id);
				if (row?.ledger_rev !== item.ledger_rev)
					return { ok: false, code: "changed" };
				paths.push(row.path);
			}
			const now = this.now();
			for (const path of paths) {
				publishTombstoneAt(tx, { client_id: OWNER_ORIGIN }, path, now);
				this.projection.afterFileChange(tx, { op: "delete", path });
			}
			for (const item of request.items) {
				const state = tx
					.select({ state: memoryLedger.state })
					.from(memoryLedger)
					.where(
						and(
							eq(memoryLedger.scope, request.scope),
							eq(memoryLedger.memoryId, item.memory_id),
						),
					)
					.all()[0]?.state;
				if (state !== "retired")
					throw new Error("Memory deletion did not retire a record");
			}
			return { ok: true, deleted: paths.length };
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
	private rows(scope: string): RecordRow[] {
		return this.storage.sql
			.exec<RecordRow>(
				`SELECT l.memory_id, l.path, l.ledger_rev, r.kind, r.condition, r.conclusion, l.created_at,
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
			.toArray();
	}
}

/** Page form of one record row. */
function entryOf(row: RecordRow): MemoryRecordEntry {
	return {
		memoryId: row.memory_id,
		ledgerRev: row.ledger_rev,
		kind: row.kind,
		condition: row.condition,
		learning: row.conclusion,
		learnedAt: row.created_at,
		writer: row.writer,
	};
}
