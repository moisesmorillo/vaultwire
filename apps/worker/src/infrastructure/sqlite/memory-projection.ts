/**
 * Transactional memory projection of ordinary file writes (agent-memory spec, "Markdown and the
 * derived registry"). The mutation coordinator calls it in a savepoint of each publication
 * transaction. It keeps four things in step with the final Markdown: the ledger state, the
 * current-only registry, the vector outbox and the owner issues. It never changes a ledger
 * authority field. A bounded, resumable reconcile repairs drift after a period without the
 * projection, an epoch change or a project resume.
 * @packageDocumentation
 */
import {
	classifyMemoryPath,
	isUnderMemoryPilotRoot,
	MEMORY_GENERAL_SCOPE,
	MEMORY_NOTE_MAX_BYTES,
	MEMORY_PILOT_ROOT,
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
import {
	and,
	asc,
	count,
	eq,
	gt,
	gte,
	inArray,
	lt,
	ne,
	sql,
} from "drizzle-orm";

/**
 * Most open `present` rows in the publication part of the outbox. At this limit the projection
 * writes no new `present` row, keeps the older vector, and opens an `index_debt` issue. An
 * `absent` transition always fits, because the retirement reserve holds one slot for every vector
 * that can be present.
 */
export const MEMORY_PUBLICATION_OPEN_MAX = 256;

/** Embedding model generation of the vector IDs. A model change needs a new generation. */
export const MEMORY_MODEL_GENERATION = 1;

/** Most registry rows that one scope read returns, the recall payload bound of the spec. */
export const MEMORY_REGISTRY_READ_MAX = 256;

/**
 * Most open memory issues. At the cap the projection opens no other issue, only one
 * `issue_overflow` marker. So the open range of the `(state, created_at)` index, which every
 * issue lookup reads, stays bounded.
 */
export const MEMORY_ISSUES_OPEN_MAX = 512;

/** Version of the projection rules. A change makes the stored marker old, so reconcile runs. */
export const MEMORY_PROJECTION_VERSION = 1;

/** Paths that one reconcile page evaluates. */
export const MEMORY_RECONCILE_PAGE = 16;

/** `meta` key of the projection marker. Older Workers ignore unknown `meta` keys. */
const MARKER_KEY = "memory_projection";

/** First path after every path under the pilot root (`/` + 1 is `0`). */
const PILOT_ROOT_END = `${MEMORY_PILOT_ROOT.slice(0, -1)}0`;

/**
 * Projection marker in `meta`. `epoch` and `version` name the state that the last complete
 * reconcile matched. `cursor` is `null` when reconcile is complete, or the last evaluated path
 * (`""` before the first page) while it runs.
 */
type ProjectionMarker = {
	epoch: string;
	version: number;
	cursor: string | null;
};

/**
 * Closed set of owner issue kinds that the projection opens.
 * - `oversized`: a bound note has more than 4,096 bytes, or is not text. The projection did not
 *   parse it.
 * - `invalid`: a bound note does not parse as a memory note.
 * - `mismatch`: an authority field (memory ID, scope, status, supersedes) differs from the ledger.
 * - `misnamed`: the file name of a bound note is not `<memory_id>.md`.
 * - `duplicate`: the fingerprint equals another current head in the same scope.
 * - `unbound`: a live file at a head location, or a move destination, has no ledger binding.
 * - `inactive`: a live file is at the path of a retired, superseded or withdrawn record.
 * - `index_debt`: the publication part of the outbox was full, so a head has no new vector row.
 * - `projection_error`: the projection failed. The vault write committed without memory rows.
 * - `configuration`: `SERVICE_ORIGIN` is unset, so the projection cannot form vector IDs.
 * - `issue_overflow`: the open issue cap was reached. Other issues are not recorded.
 */
export type MemoryIssueKind =
	| "oversized"
	| "invalid"
	| "mismatch"
	| "misnamed"
	| "duplicate"
	| "unbound"
	| "inactive"
	| "index_debt"
	| "projection_error"
	| "configuration"
	| "issue_overflow";

/** Issue kinds that a later valid edit of the same record resolves. */
const SUPPRESSION_ISSUES: MemoryIssueKind[] = [
	"oversized",
	"invalid",
	"mismatch",
	"misnamed",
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
 * Injected values of the projection. `enabled` is the `MEMORY_ENABLED` state of the deployment.
 * When it is `false`, the projection runs no query and writes nothing. `environment` is the
 * service origin, part of every vector ID. When it is `undefined`, the projection writes only one
 * `configuration` issue. `now` gives Unix milliseconds for row timestamps. `newIssueId` returns a
 * fresh unique issue ID. A reused ID fails the insert.
 */
export type MemoryProjectionPorts = Readonly<{
	enabled: boolean;
	environment: string | undefined;
	now: () => number;
	newIssueId: () => string;
}>;

/** One current registry row of a scope, as recall reads it. */
export type MemoryRegistryRow = typeof memoryRegistry.$inferSelect;

/** One ledger row as the projection reads it. */
type LedgerRow = typeof memoryLedger.$inferSelect;

/** The `files` columns that decide a projection, without the content. */
type FileHead = { rev: number; size: number; kind: string; deleted: number };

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
	/** @param ports - Flag, vector environment, clock and issue ID source. */
	constructor(private readonly ports: MemoryProjectionPorts) {}

	/**
	 * Whether a change can need memory work: the projection is enabled and a path is under the
	 * pilot root. Pure: it reads no storage, so the caller can skip every ordinary write before it
	 * opens a savepoint or runs a query.
	 */
	isRelevant(change: MemoryFileChange): boolean {
		if (!this.ports.enabled) return false;
		return change.op === "rename"
			? isUnderMemoryPilotRoot(change.from) || isUnderMemoryPilotRoot(change.to)
			: isUnderMemoryPilotRoot(change.path);
	}

	/**
	 * Project one committed file change inside the open transaction. An irrelevant change returns
	 * before any query. Without a vector environment it writes only the `configuration` issue.
	 * A same-scope rename of a bound head moves the binding. Then each changed path under the root
	 * is evaluated again from its final state. Parsing is total and unique indexes are checked
	 * before writes, but a real SQL error still throws. The coordinator runs this in a savepoint.
	 */
	afterFileChange(tx: VaultTransaction, change: MemoryFileChange): void {
		if (!this.isRelevant(change)) return;
		if (this.ports.environment === undefined) {
			this.openIssue(tx, "configuration", null, "SERVICE_ORIGIN");
			return;
		}
		if (change.op !== "rename") {
			this.reprojectPath(tx, change.path);
			return;
		}
		const moved = this.moveBinding(tx, change.from, change.to);
		if (!moved && isUnderMemoryPilotRoot(change.from))
			this.reprojectPath(tx, change.from);
		if (isUnderMemoryPilotRoot(change.to)) this.reprojectPath(tx, change.to);
	}

	/**
	 * Record one `projection_error` issue for a change whose projection failed and rolled back.
	 * The subject is the first changed path under the root. Repeats of an open issue are ignored.
	 */
	recordProjectionError(tx: VaultTransaction, change: MemoryFileChange): void {
		const paths =
			change.op === "rename" ? [change.from, change.to] : [change.path];
		const subject = paths.find(isUnderMemoryPilotRoot) ?? paths[0] ?? "";
		this.openIssue(tx, "projection_error", null, subject);
	}

	/**
	 * Whether reconcile has work: the projection is enabled with a vector environment, and the
	 * marker is missing, unfinished, or names another epoch or version.
	 */
	needsReconcile(tx: VaultTransaction): boolean {
		if (!this.ports.enabled || this.ports.environment === undefined)
			return false;
		const marker = this.readMarker(tx);
		return !(
			marker &&
			marker.epoch === this.epoch(tx) &&
			marker.version === MEMORY_PROJECTION_VERSION &&
			marker.cursor === null
		);
	}

	/**
	 * Run one reconcile page in the open transaction and return whether more pages remain. A
	 * marker of another epoch or version (or none) first sets every `present` vector of another
	 * epoch to `absent` and deletes registry rows of another epoch. Then each page evaluates the
	 * next 16 paths (live and deleted files under the root, and every ledger path) in path order,
	 * with the same rules as {@link afterFileChange}. The cursor in the marker moves only when the
	 * page commits. So an interrupted page runs again. The last page writes a complete marker.
	 */
	reconcileBatch(tx: VaultTransaction): boolean {
		if (!this.needsReconcile(tx)) return false;
		const epoch = this.epoch(tx);
		const marker = this.readMarker(tx);
		let cursor: string;
		if (
			marker?.epoch === epoch &&
			marker.version === MEMORY_PROJECTION_VERSION &&
			marker.cursor !== null
		)
			cursor = marker.cursor;
		else {
			this.retireOtherEpochs(tx, epoch);
			cursor = "";
		}
		const page = this.reconcilePage(tx, cursor);
		for (const path of page) this.reprojectPath(tx, path);
		const done = page.length < MEMORY_RECONCILE_PAGE;
		this.writeMarker(tx, {
			epoch,
			version: MEMORY_PROJECTION_VERSION,
			cursor: done ? null : (page.at(-1) ?? cursor),
		});
		return !done;
	}

	/**
	 * Current registry rows of one scope in memory ID order, at most 256. One indexed range read
	 * of the primary key. It never returns a row of another epoch, so a restore that changed the
	 * vault epoch serves nothing until reconcile runs.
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
			const file = this.fileHead(tx, head.path);
			if (file?.deleted !== 0) continue;
			const evaluation = this.evaluate(tx, head, file);
			if (
				evaluation.kind === "valid" &&
				evaluation.fingerprint === head.fingerprint
			)
				this.writeRegistry(tx, head, evaluation);
		}
	}

	/**
	 * Move the binding of a bound head on a rename between two head locations of the same active
	 * scope, when no other ledger row holds the destination. Returns whether it moved the binding.
	 * The caller then evaluates the destination, which suppresses a misnamed note.
	 */
	private moveBinding(tx: VaultTransaction, from: string, to: string): boolean {
		if (!isUnderMemoryPilotRoot(from) || !isUnderMemoryPilotRoot(to))
			return false;
		const destination = classifyMemoryPath(to);
		if (!isHeadLocation(destination)) return false;
		const source = this.boundLedger(tx, from);
		if (!source || !HEAD_STATES.includes(source.state)) return false;
		if (this.scopeOf(tx, destination) !== source.scope) return false;
		if (this.boundLedger(tx, to)) return false;
		tx.update(memoryLedger)
			.set({
				path: to,
				ledgerRev: source.ledgerRev + 1,
				updatedAt: this.ports.now(),
			})
			.where(
				and(
					eq(memoryLedger.scope, source.scope),
					eq(memoryLedger.memoryId, source.memoryId),
				),
			)
			.run();
		tx.update(memoryRegistry)
			.set({ path: to })
			.where(
				and(
					eq(memoryRegistry.scope, source.scope),
					eq(memoryRegistry.memoryId, source.memoryId),
				),
			)
			.run();
		return true;
	}

	/**
	 * Evaluate one path under the root from its final file and ledger state. Quarantine and the
	 * paths of a suspended project change nothing. A path without a binding gets an `unbound`
	 * issue while a live file is at a head location. A bound path in a final state gets an
	 * `inactive` issue while a live file is there. A bound head without a live file retires. A
	 * live bound head is suppressed or becomes current. Issues whose cause went away resolve.
	 */
	private reprojectPath(tx: VaultTransaction, path: string): void {
		const location = classifyMemoryPath(path);
		if (location.kind === "outside" || location.kind === "quarantine") return;
		if (
			location.kind === "project" &&
			this.projectState(tx, location.displayPath) === "suspended"
		)
			return;
		const head = this.boundLedger(tx, path);
		if (head && this.isSuspendedScope(tx, head.scope)) return;
		const file = this.fileHead(tx, path);
		const live = file?.deleted === 0;
		if (!head) {
			this.resolveIssues(tx, path, ["inactive"]);
			if (live && isHeadLocation(location))
				this.openIssue(tx, "unbound", this.scopeOf(tx, location), path);
			else this.resolveIssues(tx, path, ["unbound"]);
			return;
		}
		this.resolveIssues(tx, path, ["unbound"]);
		if (!HEAD_STATES.includes(head.state)) {
			if (live) this.openIssue(tx, "inactive", head.scope, path);
			else this.resolveIssues(tx, path, ["inactive"]);
			return;
		}
		if (!file || !live) {
			this.retire(tx, head);
			return;
		}
		const evaluation = this.evaluate(tx, head, file);
		if (evaluation.kind !== "valid") {
			this.suppress(tx, head, evaluation.kind);
			return;
		}
		if (path.split("/").at(-1) !== `${head.memoryId}.md`) {
			this.suppress(tx, head, "misnamed");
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
		this.makeCurrent(tx, head, evaluation);
	}

	/**
	 * Make one valid head current: update the ledger only when its state, head revision or
	 * fingerprint changes, write the registry row, publish the vector and resolve the suppression
	 * issues of the record.
	 */
	private makeCurrent(
		tx: VaultTransaction,
		head: LedgerRow,
		evaluation: Extract<Evaluation, { kind: "valid" }>,
	): void {
		if (
			head.state !== "current" ||
			head.headRev !== evaluation.rev ||
			head.fingerprint !== evaluation.fingerprint
		)
			tx.update(memoryLedger)
				.set({
					state: "current",
					headRev: evaluation.rev,
					fingerprint: evaluation.fingerprint,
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
		this.writeRegistry(tx, head, evaluation);
		this.publishVector(tx, head, evaluation.rev);
		this.resolveIssues(tx, head.memoryId, SUPPRESSION_ISSUES);
	}

	/**
	 * Check the live file of a bound ledger row. It uses `kind` and `size` first and loads the
	 * content only for text of at most 4,096 bytes. A note must match the ledger memory ID, scope
	 * and predecessor and carry `status: current`.
	 */
	private evaluate(
		tx: VaultTransaction,
		head: LedgerRow,
		file: FileHead,
	): Evaluation {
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
	 * Ask for the vector of a new head revision. It checks capacity first. When the publication
	 * part already holds 256 open `present` rows, it keeps the older vectors, so the sweep can
	 * repair them, and opens an `index_debt` issue. Otherwise it writes the `present` row, retires
	 * the older vectors and resolves an open `index_debt` issue of the record.
	 */
	private publishVector(
		tx: VaultTransaction,
		head: LedgerRow,
		rev: number,
	): void {
		const epoch = this.epoch(tx);
		const vectorId = memoryVectorId({
			environment: this.ports.environment ?? "",
			scope: head.scope,
			memoryId: head.memoryId,
			epoch,
			rev,
			modelGeneration: MEMORY_MODEL_GENERATION,
		});
		const existing = tx
			.select()
			.from(memoryVectorState)
			.where(eq(memoryVectorState.vectorId, vectorId))
			.all()[0];
		if (existing?.desired !== "present") {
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
			if (existing)
				tx.update(memoryVectorState)
					.set({
						desired: "present",
						obligationGeneration: existing.obligationGeneration + 1,
						reconcileState: "open",
						updatedAt: at,
					})
					.where(eq(memoryVectorState.vectorId, vectorId))
					.run();
			else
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
		this.retireVectors(tx, head, vectorId);
		this.resolveIssues(tx, head.memoryId, ["index_debt"]);
	}

	/**
	 * Open one issue unless an open issue of the same kind and subject exists. At
	 * {@link MEMORY_ISSUES_OPEN_MAX} open issues it opens only one `issue_overflow` issue. Both
	 * lookups read the bounded open range of the `(state, created_at)` index.
	 */
	private openIssue(
		tx: VaultTransaction,
		kind: MemoryIssueKind,
		scope: string | null,
		subject: string,
	): void {
		const existing = tx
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
		if (existing.length > 0) return;
		if (kind !== "issue_overflow") {
			const open =
				tx
					.select({ open: count() })
					.from(memoryIssues)
					.where(eq(memoryIssues.state, "open"))
					.all()[0]?.open ?? 0;
			if (open >= MEMORY_ISSUES_OPEN_MAX) {
				this.openIssue(tx, "issue_overflow", null, "memory_issues");
				return;
			}
		}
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

	/** Resolve the open issues of one subject whose kind is in `kinds`. */
	private resolveIssues(
		tx: VaultTransaction,
		subject: string,
		kinds: MemoryIssueKind[],
	): void {
		tx.update(memoryIssues)
			.set({ state: "resolved", resolvedAt: this.ports.now() })
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.subject, subject),
					inArray(memoryIssues.kind, kinds),
				),
			)
			.run();
	}

	/**
	 * Before a full reconcile, set every `present` vector of another epoch to `absent` with a new
	 * obligation generation, and delete registry rows of another epoch. Old-epoch rows are never
	 * served, and their vectors must not stay in the index.
	 */
	private retireOtherEpochs(tx: VaultTransaction, epoch: string): void {
		tx.update(memoryVectorState)
			.set({
				desired: "absent",
				obligationGeneration: sql`${memoryVectorState.obligationGeneration} + 1`,
				reconcileState: "open",
				updatedAt: this.ports.now(),
			})
			.where(
				and(
					eq(memoryVectorState.desired, "present"),
					ne(memoryVectorState.epoch, epoch),
				),
			)
			.run();
		tx.delete(memoryRegistry).where(ne(memoryRegistry.epoch, epoch)).run();
	}

	/**
	 * The next reconcile page after `cursor`: at most 16 distinct paths in order, from the `files`
	 * range under the root (live and deleted) and from the ledger paths. Two indexed range reads.
	 */
	private reconcilePage(tx: VaultTransaction, cursor: string): string[] {
		const fileRange = tx
			.select({ path: files.path })
			.from(files)
			.where(
				and(
					cursor < MEMORY_PILOT_ROOT
						? gte(files.path, MEMORY_PILOT_ROOT)
						: gt(files.path, cursor),
					lt(files.path, PILOT_ROOT_END),
				),
			)
			.orderBy(asc(files.path))
			.limit(MEMORY_RECONCILE_PAGE)
			.all();
		const ledgerRange = tx
			.select({ path: memoryLedger.path })
			.from(memoryLedger)
			.where(gt(memoryLedger.path, cursor))
			.orderBy(asc(memoryLedger.path))
			.limit(MEMORY_RECONCILE_PAGE)
			.all();
		return [
			...new Set(
				[...fileRange, ...ledgerRange].flatMap((row) =>
					row.path === null ? [] : [row.path],
				),
			),
		]
			.sort()
			.slice(0, MEMORY_RECONCILE_PAGE);
	}

	/** The stored projection marker, or `null` when it is missing or malformed. */
	private readMarker(tx: VaultTransaction): ProjectionMarker | null {
		const value = tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, MARKER_KEY))
			.all()[0]?.value;
		if (value === undefined) return null;
		try {
			const parsed: unknown = JSON.parse(value);
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				"epoch" in parsed &&
				"version" in parsed &&
				"cursor" in parsed &&
				typeof parsed.epoch === "string" &&
				typeof parsed.version === "number" &&
				(parsed.cursor === null || typeof parsed.cursor === "string")
			)
				return {
					epoch: parsed.epoch,
					version: parsed.version,
					cursor: parsed.cursor,
				};
		} catch {
			return null;
		}
		return null;
	}

	/** Insert or replace the projection marker. */
	private writeMarker(tx: VaultTransaction, marker: ProjectionMarker): void {
		const value = JSON.stringify(marker);
		tx.insert(meta)
			.values({ key: MARKER_KEY, value })
			.onConflictDoUpdate({ target: meta.key, set: { value } })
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

	/** The decision columns of the `files` row at a path, without its content. */
	private fileHead(tx: VaultTransaction, path: string): FileHead | undefined {
		return tx
			.select({
				rev: files.rev,
				size: files.size,
				kind: files.kind,
				deleted: files.deleted,
			})
			.from(files)
			.where(eq(files.path, path))
			.all()[0];
	}

	/**
	 * Scope of a location: `general`, the project ID of an active enrolled display folder, or
	 * `null` for an unknown or suspended folder, or a location outside both areas.
	 */
	private scopeOf(
		tx: VaultTransaction,
		location: MemoryPathLocation,
	): string | null {
		if (location.kind === "general") return MEMORY_GENERAL_SCOPE;
		if (location.kind !== "project") return null;
		const project = tx
			.select({
				projectId: memoryProjects.projectId,
				state: memoryProjects.state,
			})
			.from(memoryProjects)
			.where(eq(memoryProjects.displayPath, location.displayPath))
			.all()[0];
		return project?.state === "active" ? project.projectId : null;
	}

	/** State of the project with a display folder, or `null` when none is enrolled. */
	private projectState(
		tx: VaultTransaction,
		displayPath: string,
	): string | null {
		return (
			tx
				.select({ state: memoryProjects.state })
				.from(memoryProjects)
				.where(eq(memoryProjects.displayPath, displayPath))
				.all()[0]?.state ?? null
		);
	}

	/** Whether a ledger scope is a suspended project. General memory is never suspended. */
	private isSuspendedScope(tx: VaultTransaction, scope: string): boolean {
		if (scope === MEMORY_GENERAL_SCOPE) return false;
		return (
			tx
				.select({ state: memoryProjects.state })
				.from(memoryProjects)
				.where(eq(memoryProjects.projectId, scope))
				.all()[0]?.state === "suspended"
		);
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

/**
 * Make the projection reconcile again: delete the marker. Run it in the transaction of an owner
 * action that makes frozen rows visible again, such as a project resume.
 */
export function invalidateMemoryProjection(
	storage: DurableObjectStorage,
): void {
	storage.sql.exec("DELETE FROM meta WHERE key = ?", MARKER_KEY);
}
