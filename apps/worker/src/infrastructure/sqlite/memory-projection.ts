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
	findMemoryTextHazard,
	MEMORY_ISSUES_OPEN_MAX,
	type MemoryIssueKind,
} from "@vaultwire/protocol";
import {
	classifyMemoryPath,
	compareUtf8,
	isUnderMemoryRoot,
	MEMORY_GENERAL_SCOPE,
	MEMORY_NOTE_MAX_BYTES,
	MEMORY_RETIRED_PILOT_ROOT,
	MEMORY_ROOT,
	type MemoryNote,
	type MemoryPathLocation,
	memoryFingerprint,
	memoryVectorId,
	parseMemoryNote,
} from "@worker/application/memory-notes";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	dropLocalVector,
	dropLocalVectorsById,
} from "@worker/infrastructure/sqlite/memory-local-vectors";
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
	max,
	ne,
	notInArray,
	or,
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
 * Most open memory issues, from the protocol. At the cap the projection opens no other issue,
 * only one `issue_overflow` marker. So the open range of the `(state, created_at)` index, which
 * every issue lookup reads, stays bounded.
 */
export { MEMORY_ISSUES_OPEN_MAX };

/** Version of the projection rules. A change makes the stored marker old, so reconcile runs. */
export const MEMORY_PROJECTION_VERSION = 1;

/** Most vector or registry rows of another epoch that one reconcile batch changes. */
export const MEMORY_EPOCH_SWEEP_BATCH = 64;

/**
 * Database byte budget of memory writes. `hasMemoryRoom` is checked before a projection starts,
 * and `keepsMemoryRows` after its rows are written. A `false` result stops the work.
 */
export type MemoryBudget = Readonly<{
	hasMemoryRoom: () => boolean;
	keepsMemoryRows: () => boolean;
}>;

/** Paths that one reconcile page evaluates. */
export const MEMORY_RECONCILE_PAGE = 16;

/** `meta` key of the projection marker. Older Workers ignore unknown `meta` keys. */
const MARKER_KEY = "memory_projection";

/** Exclusive upper bound for memory paths in SQLite byte order (`/` + 1 is `0`). */
const MEMORY_ROOT_END = `${MEMORY_ROOT.slice(0, -1)}0`;

/** Select memory files after the optional reconcile cursor. Exclude the retired pilot from counts and watermarks too. */
export function memoryFileRange(cursor = "") {
	return and(
		cursor < MEMORY_ROOT
			? gte(files.path, MEMORY_ROOT)
			: gt(files.path, cursor),
		lt(files.path, MEMORY_ROOT_END),
		or(
			lt(files.path, MEMORY_RETIRED_PILOT_ROOT),
			gte(files.path, `${MEMORY_RETIRED_PILOT_ROOT.slice(0, -1)}0`),
		),
	);
}

/**
 * Projection marker in `meta`. `epoch` and `version` name the state that the last complete
 * reconcile matched. `cursor` is `null` when reconcile is complete, or the last evaluated path
 * (`""` before the first page) while it runs. `seq` is the watermark: the highest `files.seq`
 * under the memory root that the projection covered. `failed` is true when a path of the running
 * pass recorded a `projection_error`, so the pass restarts instead of completing.
 */
type ProjectionMarker = {
	epoch: string;
	version: number;
	cursor: string | null;
	seq: number;
	failed?: boolean;
};

// The protocol schema `MemoryIssueKindSchema` defines each owner issue kind.
export type { MemoryIssueKind };

/**
 * External processing policy of one revision (agent-memory spec, eligibility policy): the same
 * secret, credential and instruction checks as capture. Only an eligible revision may reach
 * Workers AI and Vectorize. Read authority and recall eligibility are separate checks.
 */
export function isMemoryVectorEligible(
	condition: string,
	conclusion: string,
): boolean {
	return (
		findMemoryTextHazard(condition) === null &&
		findMemoryTextHazard(conclusion) === null
	);
}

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
 * fresh unique issue ID. A reused ID fails the insert. `onVectorWork`, when set, runs each time
 * the projection opens an outbox row, so the Vault can request an indexer alarm. It runs inside
 * the caller's transaction, which can still roll back. So it must only request work, never
 * write.
 */
export type MemoryProjectionPorts = Readonly<{
	enabled: boolean;
	environment: string | undefined;
	now: () => number;
	newIssueId: () => string;
	onVectorWork?: () => void;
}>;

/** One current registry row of a scope, as recall reads it. */
export type MemoryRegistryRow = typeof memoryRegistry.$inferSelect;

/** One ledger row as the projection reads it. */
type LedgerRow = typeof memoryLedger.$inferSelect;

/** The `files` columns that decide a projection, without the content. */
type FileHead = {
	rev: number;
	size: number;
	kind: string;
	deleted: number;
	renamedTo: string | null;
};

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
	/**
	 * Whether this instance knows that the marker watermark covers every memory write. It becomes
	 * true after one range scan finds no newer memory file, or after this instance completes a
	 * reconcile pass. Then `advanceWatermark` sets the watermark to each projected write's own
	 * sequence, and `needsReconcile` does no more scans. This is safe for three reasons. Within one
	 * instance the flag and the code version do not change. Every skipped or failed projection
	 * deletes the marker. A flag change or a rollback to an older Worker starts a new instance,
	 * which scans again.
	 */
	private watermarkVerified = false;

	/** @param ports - Flag, vector environment, clock and issue ID source. */
	constructor(private readonly ports: MemoryProjectionPorts) {}

	/**
	 * Whether the projection can make a captured note current: `MEMORY_ENABLED` is on and the
	 * vector environment is set. Capture refuses with `memory_disabled` otherwise.
	 */
	get canProject(): boolean {
		return this.ports.enabled && this.ports.environment !== undefined;
	}

	/**
	 * Whether a change can need memory work: the projection is enabled and a path is under the
	 * memory root. Pure: it reads no storage, so the caller can skip every ordinary write before it
	 * opens a savepoint or runs a query.
	 */
	isRelevant(change: MemoryFileChange): boolean {
		if (!this.ports.enabled) return false;
		return change.op === "rename"
			? isUnderMemoryRoot(change.from) || isUnderMemoryRoot(change.to)
			: isUnderMemoryRoot(change.path);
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
		const paths =
			change.op === "rename" ? [change.from, change.to] : [change.path];
		if (change.op !== "rename") this.reprojectPath(tx, change.path);
		else {
			const moved = this.moveBinding(tx, change.from, change.to);
			if (!moved && isUnderMemoryRoot(change.from))
				this.reprojectPath(tx, change.from);
			if (isUnderMemoryRoot(change.to)) this.reprojectPath(tx, change.to);
		}
		this.advanceWatermark(tx, paths);
		this.settleOverflow(tx);
	}

	/**
	 * Supersede one current head for a capture `replace`, in the open transaction: set its ledger
	 * state to `superseded`, delete its registry row and set each of its present vectors to
	 * `absent`. The ledger keeps the path, so a later projection of that path sees a final state.
	 * Returns `false` and changes nothing when the row is absent or not a head.
	 */
	supersedeHead(
		tx: VaultTransaction,
		scope: string,
		memoryId: string,
	): boolean {
		const head = tx
			.select()
			.from(memoryLedger)
			.where(
				and(eq(memoryLedger.scope, scope), eq(memoryLedger.memoryId, memoryId)),
			)
			.all()[0];
		if (!head || !HEAD_STATES.includes(head.state)) return false;
		tx.update(memoryLedger)
			.set({
				state: "superseded",
				ledgerRev: head.ledgerRev + 1,
				updatedAt: this.ports.now(),
			})
			.where(
				and(eq(memoryLedger.scope, scope), eq(memoryLedger.memoryId, memoryId)),
			)
			.run();
		this.removeFromRecall(tx, head);
		return true;
	}

	/**
	 * Open one owner-visible `capacity` issue for a refused capture, with the subject
	 * `<scope>:<limit>`, unless one is open for that project and limit. `limit` names the limit
	 * only, never content.
	 */
	recordCapacityRefusal(
		tx: VaultTransaction,
		scope: string,
		limit: string,
	): void {
		this.openIssue(tx, "capacity", scope, `${scope}:${limit}`);
	}

	/**
	 * Resolve the open `capacity` issues of one project for `limits`, in the open transaction. A
	 * capture calls it after a write that passed these limits.
	 */
	resolveCapacityRefusals(
		tx: VaultTransaction,
		scope: string,
		limits: readonly string[],
	): void {
		if (limits.length === 0) return;
		tx.update(memoryIssues)
			.set({ state: "resolved", resolvedAt: this.ports.now() })
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.kind, "capacity"),
					inArray(
						memoryIssues.subject,
						limits.map((limit) => `${scope}:${limit}`),
					),
				),
			)
			.run();
	}

	/**
	 * Record one `projection_error` issue for a change whose projection failed and rolled back.
	 * The subject is the first changed path under the root. Repeats of an open issue are ignored.
	 * A later projection of the path resolves it.
	 */
	recordProjectionError(tx: VaultTransaction, change: MemoryFileChange): void {
		const paths =
			change.op === "rename" ? [change.from, change.to] : [change.path];
		const subject = paths.find(isUnderMemoryRoot) ?? paths[0] ?? "";
		this.openIssue(tx, "projection_error", null, subject);
	}

	/**
	 * Delete the projection marker, so the next reconcile evaluates every memory path again. The
	 * coordinator calls it when it skips or rolls back a projection.
	 */
	invalidate(tx: VaultTransaction): void {
		tx.delete(meta).where(eq(meta.key, MARKER_KEY)).run();
	}

	/**
	 * Whether reconcile has work: the projection is enabled with a vector environment, and the
	 * marker is missing, unfinished, names another epoch or version, or has a watermark below the
	 * highest file sequence under the memory root. The last check is one primary-key range read,
	 * and it runs only until this instance verified the watermark (see `watermarkVerified`).
	 */
	needsReconcile(tx: VaultTransaction): boolean {
		if (!this.ports.enabled || this.ports.environment === undefined)
			return false;
		const marker = this.readMarker(tx);
		if (
			!marker ||
			marker.epoch !== this.epoch(tx) ||
			marker.version !== MEMORY_PROJECTION_VERSION ||
			marker.cursor !== null
		)
			return true;
		if (this.watermarkVerified) return false;
		if (marker.seq < this.rootSeq(tx, [])) return true;
		this.watermarkVerified = true;
		return false;
	}

	/**
	 * Run one reconcile batch in the open transaction and return whether more batches remain now.
	 * A new reconcile records the highest memory file sequence as its watermark. Its first batches
	 * retire at most 64 vectors and 64 registry rows of another epoch each. Then each batch
	 * evaluates the next 16 paths (files under the root, also deleted ones, and every ledger path)
	 * in UTF-8 path order, with the rules of {@link afterFileChange}. A rename tombstone replays
	 * its move first. Each path runs in a savepoint. A path that throws gets a `projection_error`
	 * issue and the cursor moves on. The pass then cannot complete: its last batch starts a new
	 * pass at cursor `""` and returns `false`, so the next scheduled alarm retries. A path whose
	 * rows cross the byte budget rolls back and stops the batch before it, and the batch returns
	 * `false`. The cursor moves only when the batch commits.
	 */
	reconcileBatch(tx: VaultTransaction, budget: MemoryBudget): boolean {
		if (!this.needsReconcile(tx)) return false;
		const epoch = this.epoch(tx);
		const stored = this.readMarker(tx);
		const marker: ProjectionMarker =
			stored?.epoch === epoch &&
			stored.version === MEMORY_PROJECTION_VERSION &&
			stored.cursor !== null
				? stored
				: {
						epoch,
						version: MEMORY_PROJECTION_VERSION,
						cursor: "",
						seq: this.rootSeq(tx, []),
					};
		if (marker.cursor === "" && this.retireOtherEpochs(tx, epoch)) {
			this.writeMarker(tx, marker);
			return true;
		}
		if (!budget.hasMemoryRoom()) {
			this.writeMarker(tx, marker);
			return false;
		}
		const page = this.reconcilePage(tx, marker.cursor ?? "");
		let cursor = marker.cursor ?? "";
		let stopped = false;
		let failed = marker.failed === true;
		for (const path of page) {
			const outcome = this.reconcilePath(tx, path, budget);
			if (outcome === "budget") {
				stopped = true;
				break;
			}
			if (outcome === "error") failed = true;
			cursor = path;
		}
		this.settleOverflow(tx);
		const done = !stopped && page.length < MEMORY_RECONCILE_PAGE;
		if (done && failed) {
			this.writeMarker(tx, { ...marker, cursor: "", failed: false });
			return false;
		}
		this.writeMarker(tx, {
			...marker,
			cursor: done ? null : cursor,
			failed: !done && failed,
		});
		if (done) this.watermarkVerified = true;
		return !done && !stopped;
	}

	/**
	 * Evaluate one reconcile path in a savepoint. Returns `budget` when its rows cross the byte
	 * budget, after the savepoint rolled back. A throw rolls back the savepoint, records a
	 * `projection_error` issue for the path when it fits, and returns `error`.
	 */
	private reconcilePath(
		tx: VaultTransaction,
		path: string,
		budget: MemoryBudget,
	): "ok" | "error" | "budget" {
		try {
			tx.transaction((savepoint) => {
				this.replayRename(savepoint, path);
				this.reprojectPath(savepoint, path);
				if (!budget.keepsMemoryRows()) throw new MemoryBudgetExceeded();
			});
			return "ok";
		} catch (error) {
			if (error instanceof MemoryBudgetExceeded) return "budget";
		}
		try {
			tx.transaction((savepoint) => {
				this.openIssue(savepoint, "projection_error", null, path);
				if (!budget.keepsMemoryRows()) throw new MemoryBudgetExceeded();
			});
		} catch {
			// The issue does not fit or cannot be written. The cursor still moves on.
		}
		return "error";
	}

	/**
	 * Replay the binding moves of a rename chain that started at `path` while the projection did
	 * not run. It follows `renamed_to` of deleted source rows, at most 16 steps, with the rules of
	 * a same-scope move. Then it evaluates the final path. A step that is not a move stops it.
	 */
	private replayRename(tx: VaultTransaction, path: string): void {
		let source = path;
		let file = this.fileHead(tx, source);
		for (let step = 0; step < MEMORY_RECONCILE_PAGE; step += 1) {
			const destination = file?.deleted === 1 ? file.renamedTo : null;
			if (!destination || !this.moveBinding(tx, source, destination)) break;
			source = destination;
			file = this.fileHead(tx, source);
		}
		if (source !== path) this.reprojectPath(tx, source);
	}

	/**
	 * Move the marker watermark to the sequence of this projected write, with point reads of the
	 * changed paths and no range scan. It runs only after this instance verified the watermark,
	 * and only for a marker of the current epoch and version.
	 */
	private advanceWatermark(tx: VaultTransaction, paths: string[]): void {
		if (!this.watermarkVerified) return;
		const marker = this.readMarker(tx);
		if (
			!marker ||
			marker.epoch !== this.epoch(tx) ||
			marker.version !== MEMORY_PROJECTION_VERSION
		)
			return;
		const seq = Math.max(
			0,
			...paths.map((path) => this.fileSeq(tx, path) ?? 0),
		);
		if (seq > marker.seq) this.writeMarker(tx, { ...marker, seq });
	}

	/** The `files.seq` of one path, or undefined. One primary-key point read. */
	private fileSeq(tx: VaultTransaction, path: string): number | undefined {
		return tx
			.select({ seq: files.seq })
			.from(files)
			.where(eq(files.path, path))
			.all()[0]?.seq;
	}

	/**
	 * Highest `files.seq` under the memory root, without the rows of `exclude`, or 0. One range
	 * read of the `files` primary key.
	 */
	private rootSeq(tx: VaultTransaction, exclude: string[]): number {
		return (
			tx
				.select({ seq: max(files.seq) })
				.from(files)
				.where(
					and(
						memoryFileRange(),
						exclude.length > 0 ? notInArray(files.path, exclude) : undefined,
					),
				)
				.all()[0]?.seq ?? 0
		);
	}

	/**
	 * Resolve the open `issue_overflow` issue when fewer than {@link MEMORY_ISSUES_OPEN_MAX} other
	 * issues are open.
	 */
	private settleOverflow(tx: VaultTransaction): void {
		const overflow = tx
			.select({ issueId: memoryIssues.issueId })
			.from(memoryIssues)
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.kind, "issue_overflow"),
				),
			)
			.limit(1)
			.all()[0];
		if (!overflow) return;
		const open =
			tx
				.select({ open: count() })
				.from(memoryIssues)
				.where(
					and(
						eq(memoryIssues.state, "open"),
						ne(memoryIssues.kind, "issue_overflow"),
					),
				)
				.all()[0]?.open ?? 0;
		if (open < MEMORY_ISSUES_OPEN_MAX)
			this.resolveIssues(tx, "memory_issues", ["issue_overflow"]);
	}

	/**
	 * Current registry rows of one scope in memory ID order, at most `limit` (default 256). One
	 * indexed range read of the primary key. It never returns a row of another epoch, so a restore
	 * that changed the vault epoch serves nothing until reconcile runs.
	 */
	currentRegistry(
		tx: VaultTransaction,
		scope: string,
		limit = MEMORY_REGISTRY_READ_MAX,
	): MemoryRegistryRow[] {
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
			.limit(Math.min(limit, MEMORY_REGISTRY_READ_MAX))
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
		if (!isUnderMemoryRoot(from) || !isUnderMemoryRoot(to)) return false;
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
		this.resolveIssues(tx, path, ["projection_error"]);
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
			this.suppress(tx, head, "misnamed", evaluation);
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
			this.suppress(tx, head, "duplicate", evaluation);
			return;
		}
		this.makeCurrent(tx, head, evaluation);
	}

	/**
	 * Make one valid head current: update the ledger only when its state, head revision or
	 * fingerprint changes, write the registry row and resolve the suppression issues of the
	 * record. Then apply the external processing policy: an eligible revision publishes its
	 * vector. An ineligible one keeps its Markdown and its registry row (literal recall reads
	 * it), retires every vector of the record and opens an `invalid` issue with the memory ID.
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
		this.resolveIssues(tx, head.memoryId, SUPPRESSION_ISSUES);
		if (
			isMemoryVectorEligible(
				evaluation.note.condition,
				evaluation.note.learning,
			)
		)
			this.publishVector(tx, head, evaluation.rev);
		else {
			this.retireVectors(tx, head, null);
			this.openIssue(tx, "invalid", head.scope, head.memoryId);
		}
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
	 * The ledger keeps its authority fields. A note that is valid but blocked (`misnamed` or
	 * `duplicate`) also records its head revision and fingerprint, so the ledger does not depend
	 * on the edits that the projection did not see. Otherwise the ledger keeps its fingerprint.
	 */
	private suppress(
		tx: VaultTransaction,
		head: LedgerRow,
		issue: MemoryIssueKind,
		valid?: Extract<Evaluation, { kind: "valid" }>,
	): void {
		const content =
			valid &&
			(head.headRev !== valid.rev || head.fingerprint !== valid.fingerprint)
				? { headRev: valid.rev, fingerprint: valid.fingerprint }
				: {};
		if (head.state !== "suppressed" || "headRev" in content)
			tx.update(memoryLedger)
				.set({
					state: "suppressed",
					...content,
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
		state: "retired",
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
	 * Set every `present` vector of a record to `absent`, except `keep`, and delete its local
	 * vector unless it is `keep`. Each change opens a new obligation generation, so an indexer that
	 * started earlier cannot close it or store a local vector. This transition uses the retirement
	 * reserve and never waits for publication capacity.
	 */
	private retireVectors(
		tx: VaultTransaction,
		head: LedgerRow,
		keep: string | null,
	): void {
		dropLocalVector(tx, head, keep);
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
			this.ports.onVectorWork?.();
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
			this.ports.onVectorWork?.();
		}
		this.retireVectors(tx, head, vectorId);
		this.resolveIssues(tx, head.memoryId, ["index_debt"]);
	}

	/**
	 * Open one issue unless an open issue of the same kind and subject exists. An existing issue
	 * gets the new scope, for example after a project enrollment. At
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
			.select({ issueId: memoryIssues.issueId, scope: memoryIssues.scope })
			.from(memoryIssues)
			.where(
				and(
					eq(memoryIssues.state, "open"),
					eq(memoryIssues.kind, kind),
					eq(memoryIssues.subject, subject),
				),
			)
			.limit(1)
			.all()[0];
		if (existing) {
			if (existing.scope !== scope)
				tx.update(memoryIssues)
					.set({ scope })
					.where(eq(memoryIssues.issueId, existing.issueId))
					.run();
			return;
		}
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
	 * Retire at most 64 `present` vectors of another epoch (to `absent`, with a new obligation
	 * generation), delete their local vectors, and delete at most 64 registry rows of another
	 * epoch. Old-epoch rows are never served, and their vectors must not stay in the index. Returns
	 * whether a limit was reached, so more rows can remain. A next batch continues, because the
	 * rows it changed no longer match.
	 */
	private retireOtherEpochs(tx: VaultTransaction, epoch: string): boolean {
		const vectors = tx
			.select({
				vectorId: memoryVectorState.vectorId,
				generation: memoryVectorState.obligationGeneration,
			})
			.from(memoryVectorState)
			.where(
				and(
					eq(memoryVectorState.desired, "present"),
					ne(memoryVectorState.epoch, epoch),
				),
			)
			.limit(MEMORY_EPOCH_SWEEP_BATCH)
			.all();
		const at = this.ports.now();
		for (const row of vectors) {
			tx.update(memoryVectorState)
				.set({
					desired: "absent",
					obligationGeneration: row.generation + 1,
					reconcileState: "open",
					updatedAt: at,
				})
				.where(eq(memoryVectorState.vectorId, row.vectorId))
				.run();
			this.ports.onVectorWork?.();
		}
		dropLocalVectorsById(
			tx,
			vectors.map((row) => row.vectorId),
		);
		const registryRows = tx
			.select({
				scope: memoryRegistry.scope,
				memoryId: memoryRegistry.memoryId,
			})
			.from(memoryRegistry)
			.where(ne(memoryRegistry.epoch, epoch))
			.limit(MEMORY_EPOCH_SWEEP_BATCH)
			.all();
		for (const row of registryRows)
			tx.delete(memoryRegistry)
				.where(
					and(
						eq(memoryRegistry.scope, row.scope),
						eq(memoryRegistry.memoryId, row.memoryId),
					),
				)
				.run();
		return (
			vectors.length === MEMORY_EPOCH_SWEEP_BATCH ||
			registryRows.length === MEMORY_EPOCH_SWEEP_BATCH
		);
	}

	/**
	 * The next reconcile page after `cursor`: at most 16 distinct paths in order, from the `files`
	 * range under the root (live and deleted) and from the ledger paths. Two indexed range reads.
	 */
	private reconcilePage(tx: VaultTransaction, cursor: string): string[] {
		const fileRange = tx
			.select({ path: files.path })
			.from(files)
			.where(memoryFileRange(cursor))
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
			.sort(compareUtf8)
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
				"seq" in parsed &&
				typeof parsed.seq === "number" &&
				typeof parsed.epoch === "string" &&
				typeof parsed.version === "number" &&
				(parsed.cursor === null || typeof parsed.cursor === "string")
			)
				return {
					epoch: parsed.epoch,
					version: parsed.version,
					cursor: parsed.cursor,
					seq: parsed.seq,
					failed: "failed" in parsed && parsed.failed === true,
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
				renamedTo: files.renamedTo,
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

/** Marks a reconcile path whose rows would cross the database byte limit. */
class MemoryBudgetExceeded extends Error {}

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
