/**
 * Transactional memory projection of ordinary file writes (agent-memory spec, "Markdown and the
 * derived registry"). The mutation coordinator calls it in the same synchronous transaction as
 * each publication. It keeps four things in step with the final Markdown: the ledger state, the
 * current-only registry, the vector outbox and the owner issues. It never changes a ledger
 * authority field.
 * @packageDocumentation
 */
import {
	classifyMemoryPath,
	isUnderMemoryPilotRoot,
	MEMORY_GENERAL_SCOPE,
	MEMORY_NOTE_MAX_BYTES,
	type MemoryNote,
	type MemoryPathLocation,
	memoryFingerprint,
	memoryVectorId,
	parseMemoryNote,
} from "@worker/application/memory-notes";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	files,
	memoryIssues,
	memoryLedger,
	memoryProjects,
	memoryRegistry,
	memoryVectorState,
	meta,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, asc, count, eq, inArray, ne } from "drizzle-orm";

/**
 * Most open `present` rows in the publication part of the outbox. At this limit the projection
 * writes no new `present` row and opens an `index_debt` issue. An `absent` transition always
 * fits, because the retirement reserve holds one slot for every vector that can be present.
 */
export const MEMORY_PUBLICATION_OPEN_MAX = 256;

/** Embedding model generation of the vector IDs. A model change needs a new generation. */
export const MEMORY_MODEL_GENERATION = 1;

/** Most registry rows that one scope read returns, the recall payload bound of the spec. */
export const MEMORY_REGISTRY_READ_MAX = 256;

/**
 * Closed set of owner issue kinds that the projection opens.
 * - `oversized`: a bound note has more than 4,096 bytes, or is not text. The projection did not
 *   parse it.
 * - `invalid`: a bound note does not parse as a memory note.
 * - `mismatch`: an authority field (memory ID, scope, status, supersedes) differs from the ledger.
 * - `duplicate`: the fingerprint equals another current head in the same scope.
 * - `unbound`: a file at a head location, or a move destination, has no ledger binding.
 * - `inactive`: a write reached the path of a retired, superseded or withdrawn record.
 * - `index_debt`: the publication part of the outbox was full, so a head has no vector row.
 */
export type MemoryIssueKind =
	| "oversized"
	| "invalid"
	| "mismatch"
	| "duplicate"
	| "unbound"
	| "inactive"
	| "index_debt";

/** Issue kinds that a later valid edit of the same record resolves. */
const SUPPRESSION_ISSUES: MemoryIssueKind[] = [
	"oversized",
	"invalid",
	"mismatch",
	"duplicate",
];

/**
 * The final file effect of one committed mutation. `put` covers PUT, append, edit and restore.
 * `rename` names the source and the destination.
 */
export type MemoryFileChange =
	| { op: "put"; path: string }
	| { op: "delete"; path: string }
	| { op: "rename"; from: string; to: string };

/**
 * Injected values of the projection. `enabled` is the `MEMORY_ENABLED` state of the deployment:
 * when it is `false`, the projection returns before any query and writes no memory row, issue or
 * outbox entry. `environment` is the service origin, part of every vector ID. `now` gives Unix milliseconds for row timestamps. `newIssueId` returns a fresh unique issue
 * ID. A reused ID fails the insert.
 */
export type MemoryProjectionPorts = Readonly<{
	enabled: boolean;
	environment: string;
	now: () => number;
	newIssueId: () => string;
}>;

/** One current registry row of a scope, as recall reads it. */
export type MemoryRegistryRow = typeof memoryRegistry.$inferSelect;

/** One ledger row as the projection reads it. */
type LedgerRow = typeof memoryLedger.$inferSelect;

/**
 * Result of checking one bound file against its ledger row. `valid` carries the parsed note and
 * its fingerprint. The other kinds name the issue to open.
 */
type Evaluation =
	| { kind: "valid"; note: MemoryNote; fingerprint: string; rev: number }
	| { kind: "oversized" | "invalid" | "mismatch" };

/** Ledger states that can still be a recall head. Other states never return to `current` here. */
const HEAD_STATES = ["current", "suppressed"];

/** Map ordinary file mutations to memory registry, ledger state, outbox and issue rows. */
export class MemoryProjection {
	/** @param ports - Vector environment, clock and issue ID source. */
	constructor(private readonly ports: MemoryProjectionPorts) {}

	/**
	 * Project one committed file change inside the open coordinator transaction. A disabled
	 * projection, or a change whose paths are all outside the pilot root, returns before any query. The function never fails a
	 * valid ordinary write for a memory reason: it parses totally and checks the unique indexes
	 * before it writes. Real SQL errors still throw and roll back the whole mutation.
	 */
	afterFileChange(tx: VaultTransaction, change: MemoryFileChange): void {
		if (!this.ports.enabled) return;
		if (change.op === "rename") {
			const fromInside = isUnderMemoryPilotRoot(change.from);
			const toInside = isUnderMemoryPilotRoot(change.to);
			if (!fromInside && !toInside) return;
			this.projectRename(tx, change.from, change.to, fromInside);
			return;
		}
		if (!isUnderMemoryPilotRoot(change.path)) return;
		if (change.op === "delete") this.projectDelete(tx, change.path);
		else this.projectPut(tx, change.path);
	}

	/**
	 * Current registry rows of one scope in memory ID order, at most 256. One indexed range read
	 * of the primary key. It never returns a row of another epoch, so a restore that changed the
	 * vault epoch serves nothing until the projection is rebuilt.
	 */
	currentRegistry(tx: VaultTransaction, scope: string): MemoryRegistryRow[] {
		return tx
			.select()
			.from(memoryRegistry)
			.where(
				and(
					eq(memoryRegistry.scope, scope),
					eq(memoryRegistry.epoch, this.epoch(tx)),
				),
			)
			.orderBy(asc(memoryRegistry.memoryId))
			.limit(MEMORY_REGISTRY_READ_MAX)
			.all();
	}

	/**
	 * Rebuild the registry of one scope from the ledger and the live files under the current
	 * epoch. It deletes every registry row of the scope, then adds one row for each `current`
	 * ledger row whose file still checks as valid with the same fingerprint. It changes no ledger,
	 * outbox or issue row, so the registry stays a disposable projection.
	 */
	rebuild(tx: VaultTransaction, scope: string): void {
		tx.delete(memoryRegistry).where(eq(memoryRegistry.scope, scope)).run();
		const heads = tx
			.select()
			.from(memoryLedger)
			.where(
				and(eq(memoryLedger.scope, scope), eq(memoryLedger.state, "current")),
			)
			.all();
		for (const head of heads) {
			const evaluation = this.evaluate(tx, head);
			if (
				evaluation.kind === "valid" &&
				evaluation.fingerprint === head.fingerprint
			)
				this.writeRegistry(tx, head, evaluation);
		}
	}

	/** Project a PUT, append, edit or restore at one path under the pilot root. */
	private projectPut(tx: VaultTransaction, path: string): void {
		const location = classifyMemoryPath(path);
		if (location.kind === "quarantine") return;
		const head = this.boundLedger(tx, path);
		if (!head) {
			if (isHeadLocation(location))
				this.openIssue(tx, "unbound", this.scopeOf(tx, location), path);
			return;
		}
		if (!HEAD_STATES.includes(head.state)) {
			this.openIssue(tx, "inactive", head.scope, head.memoryId);
			return;
		}
		const evaluation = this.evaluate(tx, head);
		if (evaluation.kind !== "valid") {
			this.suppress(tx, head, evaluation.kind);
			return;
		}
		const duplicate = tx
			.select({ memoryId: memoryLedger.memoryId })
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, head.scope),
					eq(memoryLedger.fingerprint, evaluation.fingerprint),
					eq(memoryLedger.state, "current"),
					ne(memoryLedger.memoryId, head.memoryId),
				),
			)
			.limit(1)
			.all()[0];
		if (duplicate) {
			this.suppress(tx, head, "duplicate");
			return;
		}
		const at = this.ports.now();
		tx.update(memoryLedger)
			.set({
				state: "current",
				headRev: evaluation.rev,
				fingerprint: evaluation.fingerprint,
				ledgerRev: head.ledgerRev + 1,
				updatedAt: at,
			})
			.where(
				and(
					eq(memoryLedger.scope, head.scope),
					eq(memoryLedger.memoryId, head.memoryId),
				),
			)
			.run();
		this.writeRegistry(tx, head, evaluation);
		this.publishVector(tx, head, evaluation.rev);
		tx.update(memoryIssues)
			.set({ state: "resolved", resolvedAt: at })
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.subject, head.memoryId),
					inArray(memoryIssues.kind, SUPPRESSION_ISSUES),
				),
			)
			.run();
	}

	/** Retire the bound head of a deleted path. A predecessor never becomes current again. */
	private projectDelete(tx: VaultTransaction, path: string): void {
		if (classifyMemoryPath(path).kind === "quarantine") return;
		const head = this.boundLedger(tx, path);
		if (head && HEAD_STATES.includes(head.state)) this.retire(tx, head);
	}

	/**
	 * Keep the binding of a same-scope rename between two free head locations. The destination
	 * file revision is a new head revision. So a current head gets a vector for it under the
	 * publication limit, and its older vectors become `absent`. Every other move of a bound head
	 * retires it. A destination under the root then stays unbound with an issue. A
	 * source without a binding projects the destination as an ordinary PUT.
	 */
	private projectRename(
		tx: VaultTransaction,
		from: string,
		to: string,
		fromInside: boolean,
	): void {
		const source =
			fromInside && classifyMemoryPath(from).kind !== "quarantine"
				? this.boundLedger(tx, from)
				: undefined;
		if (!source || !HEAD_STATES.includes(source.state)) {
			if (isUnderMemoryPilotRoot(to)) this.projectPut(tx, to);
			return;
		}
		const destination = classifyMemoryPath(to);
		const destinationScope = isHeadLocation(destination)
			? this.scopeOf(tx, destination)
			: null;
		if (
			destinationScope === source.scope &&
			this.boundLedger(tx, to) === undefined
		) {
			const rev = this.fileRevision(tx, to);
			const at = this.ports.now();
			tx.update(memoryLedger)
				.set({
					path: to,
					headRev: rev,
					ledgerRev: source.ledgerRev + 1,
					updatedAt: at,
				})
				.where(
					and(
						eq(memoryLedger.scope, source.scope),
						eq(memoryLedger.memoryId, source.memoryId),
					),
				)
				.run();
			tx.update(memoryRegistry)
				.set({ path: to, rev, updatedAt: at })
				.where(
					and(
						eq(memoryRegistry.scope, source.scope),
						eq(memoryRegistry.memoryId, source.memoryId),
					),
				)
				.run();
			if (source.state === "current") this.publishVector(tx, source, rev);
			return;
		}
		this.retire(tx, source);
		if (destination.kind !== "outside" && destination.kind !== "quarantine")
			this.openIssue(tx, "unbound", this.scopeOf(tx, destination), to);
	}

	/**
	 * Check the live file of a bound ledger row. It reads `kind` and `size` first and loads the
	 * content only for text of at most 4,096 bytes. A note must match the ledger memory ID, scope
	 * and predecessor and carry `status: current`.
	 */
	private evaluate(tx: VaultTransaction, head: LedgerRow): Evaluation {
		const file = tx
			.select({
				rev: files.rev,
				size: files.size,
				kind: files.kind,
				deleted: files.deleted,
			})
			.from(files)
			.where(eq(files.path, head.path))
			.all()[0];
		if (file?.deleted !== 0) return { kind: "invalid" };
		if (file.kind !== "text" || file.size > MEMORY_NOTE_MAX_BYTES)
			return { kind: "oversized" };
		const content = tx
			.select({ content: files.content })
			.from(files)
			.where(eq(files.path, head.path))
			.all()[0]?.content;
		const parsed = parseMemoryNote(content ?? "");
		if (!parsed.ok)
			return { kind: parsed.reason === "oversized" ? "oversized" : "invalid" };
		const note = parsed.note;
		if (
			note.memoryId !== head.memoryId ||
			note.scope !== head.scope ||
			note.status !== "current" ||
			note.supersedes !== head.supersedes
		)
			return { kind: "mismatch" };
		return {
			kind: "valid",
			note,
			rev: file.rev,
			fingerprint: memoryFingerprint(
				note.scope,
				note.kind,
				note.condition,
				note.learning,
			),
		};
	}

	/** Insert or replace the registry row of one valid head under the current epoch. */
	private writeRegistry(
		tx: VaultTransaction,
		head: LedgerRow,
		evaluation: Extract<Evaluation, { kind: "valid" }>,
	): void {
		const values = {
			path: head.path,
			epoch: this.epoch(tx),
			rev: evaluation.rev,
			kind: evaluation.note.kind,
			condition: evaluation.note.condition,
			conclusion: evaluation.note.learning,
			updatedAt: this.ports.now(),
		};
		tx.insert(memoryRegistry)
			.values({ scope: head.scope, memoryId: head.memoryId, ...values })
			.onConflictDoUpdate({
				target: [memoryRegistry.scope, memoryRegistry.memoryId],
				set: values,
			})
			.run();
	}

	/**
	 * Mark a head `suppressed`, remove it from recall, retire its vectors and open the issue.
	 * The ledger keeps its authority fields and its fingerprint.
	 */
	private suppress(
		tx: VaultTransaction,
		head: LedgerRow,
		issue: MemoryIssueKind,
	): void {
		if (head.state !== "suppressed") this.setState(tx, head, "suppressed");
		this.removeFromRecall(tx, head);
		this.openIssue(tx, issue, head.scope, head.memoryId);
	}

	/** Mark a head `retired`, remove it from recall and retire its vectors. */
	private retire(tx: VaultTransaction, head: LedgerRow): void {
		this.setState(tx, head, "retired");
		this.removeFromRecall(tx, head);
	}

	/** Change the ledger state of one row and count the change in `ledger_rev`. */
	private setState(
		tx: VaultTransaction,
		head: LedgerRow,
		state: "suppressed" | "retired",
	): void {
		tx.update(memoryLedger)
			.set({
				state,
				ledgerRev: head.ledgerRev + 1,
				updatedAt: this.ports.now(),
			})
			.where(
				and(
					eq(memoryLedger.scope, head.scope),
					eq(memoryLedger.memoryId, head.memoryId),
				),
			)
			.run();
	}

	/** Delete the registry row of one record and set each of its present vectors to `absent`. */
	private removeFromRecall(tx: VaultTransaction, head: LedgerRow): void {
		tx.delete(memoryRegistry)
			.where(
				and(
					eq(memoryRegistry.scope, head.scope),
					eq(memoryRegistry.memoryId, head.memoryId),
				),
			)
			.run();
		this.retireVectors(tx, head, null);
	}

	/**
	 * Set every `present` vector of a record to `absent`, except `keep`. Each change opens a new
	 * obligation generation, so an indexer that started earlier cannot close it. This transition
	 * uses the retirement reserve and never waits for publication capacity.
	 */
	private retireVectors(
		tx: VaultTransaction,
		head: LedgerRow,
		keep: string | null,
	): void {
		const present = tx
			.select({
				vectorId: memoryVectorState.vectorId,
				generation: memoryVectorState.obligationGeneration,
			})
			.from(memoryVectorState)
			.where(
				and(
					eq(memoryVectorState.scope, head.scope),
					eq(memoryVectorState.memoryId, head.memoryId),
					eq(memoryVectorState.desired, "present"),
				),
			)
			.all();
		const at = this.ports.now();
		for (const row of present) {
			if (row.vectorId === keep) continue;
			tx.update(memoryVectorState)
				.set({
					desired: "absent",
					obligationGeneration: row.generation + 1,
					reconcileState: "open",
					updatedAt: at,
				})
				.where(eq(memoryVectorState.vectorId, row.vectorId))
				.run();
		}
	}

	/**
	 * Retire the older vectors of a record and ask for the vector of its new revision. When the
	 * publication part already holds 256 open `present` rows, it writes no `present` row and opens
	 * an `index_debt` issue instead. Recall then uses literal results for that record.
	 */
	private publishVector(
		tx: VaultTransaction,
		head: LedgerRow,
		rev: number,
	): void {
		const epoch = this.epoch(tx);
		const vectorId = memoryVectorId({
			environment: this.ports.environment,
			scope: head.scope,
			memoryId: head.memoryId,
			epoch,
			rev,
			modelGeneration: MEMORY_MODEL_GENERATION,
		});
		this.retireVectors(tx, head, vectorId);
		const existing = tx
			.select()
			.from(memoryVectorState)
			.where(eq(memoryVectorState.vectorId, vectorId))
			.all()[0];
		if (existing?.desired === "present") return;
		const open =
			tx
				.select({ open: count() })
				.from(memoryVectorState)
				.where(
					and(
						eq(memoryVectorState.reconcileState, "open"),
						eq(memoryVectorState.desired, "present"),
					),
				)
				.all()[0]?.open ?? 0;
		if (open >= MEMORY_PUBLICATION_OPEN_MAX) {
			this.openIssue(tx, "index_debt", head.scope, head.memoryId);
			return;
		}
		const at = this.ports.now();
		if (existing) {
			tx.update(memoryVectorState)
				.set({
					desired: "present",
					obligationGeneration: existing.obligationGeneration + 1,
					reconcileState: "open",
					updatedAt: at,
				})
				.where(eq(memoryVectorState.vectorId, vectorId))
				.run();
			return;
		}
		tx.insert(memoryVectorState)
			.values({
				vectorId,
				scope: head.scope,
				memoryId: head.memoryId,
				epoch,
				rev,
				modelGeneration: MEMORY_MODEL_GENERATION,
				desired: "present",
				obligationGeneration: 1,
				inflightOps: 0,
				uncertainOps: 0,
				confirmedState: "absent",
				reconcileState: "open",
				updatedAt: at,
			})
			.run();
	}

	/** Open one issue unless an open issue of the same kind and subject exists. */
	private openIssue(
		tx: VaultTransaction,
		kind: MemoryIssueKind,
		scope: string | null,
		subject: string,
	): void {
		const open = tx
			.select({ issueId: memoryIssues.issueId })
			.from(memoryIssues)
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.kind, kind),
					eq(memoryIssues.subject, subject),
				),
			)
			.limit(1)
			.all();
		if (open.length > 0) return;
		tx.insert(memoryIssues)
			.values({
				issueId: this.ports.newIssueId(),
				kind,
				scope,
				subject,
				state: "open",
				createdAt: this.ports.now(),
				resolvedAt: null,
			})
			.run();
	}

	/** The ledger row bound to a path (unique), or undefined. */
	private boundLedger(
		tx: VaultTransaction,
		path: string,
	): LedgerRow | undefined {
		return tx
			.select()
			.from(memoryLedger)
			.where(eq(memoryLedger.path, path))
			.all()[0];
	}

	/**
	 * Scope of a location: `general`, the project ID of an enrolled display folder, or `null` for
	 * an unknown folder or a location outside both areas.
	 */
	private scopeOf(
		tx: VaultTransaction,
		location: MemoryPathLocation,
	): string | null {
		if (location.kind === "general") return MEMORY_GENERAL_SCOPE;
		if (location.kind !== "project") return null;
		return (
			tx
				.select({ projectId: memoryProjects.projectId })
				.from(memoryProjects)
				.where(eq(memoryProjects.displayPath, location.displayPath))
				.all()[0]?.projectId ?? null
		);
	}

	/** Revision of the live file at a path. Throws when the publication left no row. */
	private fileRevision(tx: VaultTransaction, path: string): number {
		const rev = tx
			.select({ rev: files.rev })
			.from(files)
			.where(eq(files.path, path))
			.all()[0]?.rev;
		if (rev === undefined) throw new Error("Projected file has no row");
		return rev;
	}

	/** Current vault epoch. Throws when the metadata row is missing. */
	private epoch(tx: VaultTransaction): string {
		const epoch = tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value;
		if (epoch === undefined) throw new Error("Vault epoch is missing");
		return epoch;
	}
}

/** Whether a location is a head location of a scope area. */
function isHeadLocation(location: MemoryPathLocation): boolean {
	return (
		(location.kind === "general" || location.kind === "project") &&
		location.head
	);
}
